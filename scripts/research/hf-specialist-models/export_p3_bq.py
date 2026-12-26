"""P3 read-only BigQuery export runner (FY2018-FY2025 award grain -> compressed Parquet outside repo).

Enforces Eric's guardrails programmatically:
1. Reads SQL from scripts/research/hf-specialist-models/p3_export.sql.
2. Runs a BigQuery dry run first and refuses to execute if totalBytesProcessed > 100 GB.
3. Executes ONE read-only query and streams the anonymous destination table via BigQuery Storage
   Read API into a zstd-compressed Parquet file OUTSIDE the repository.
4. Verifies exact 8 permitted columns, fiscal_year strictly in [2018, 2025], row count, and SHA256.
"""

import argparse
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
from google.cloud import bigquery, bigquery_storage
from google.oauth2.credentials import Credentials

MAX_BYTES = 100_000_000_000  # 100 GB hard guardrail
EXPECTED_COLUMNS = [
    "award_id",
    "fiscal_year",
    "description",
    "naics_code",
    "naics_description",
    "psc_code",
    "psc_description",
    "awarding_office",
]


def get_credentials() -> Credentials:
    token = subprocess.check_output(["gcloud", "auth", "print-access-token"]).decode().strip()
    return Credentials(token=token)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--sql", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path, help="Output parquet path OUTSIDE the repo")
    parser.add_argument("--meta-out", required=True, type=Path, help="Output metadata JSON path OUTSIDE the repo")
    parser.add_argument("--project", default="market-assasin")
    args = parser.parse_args()

    out_path = args.out.expanduser().resolve()
    repo_root = Path(__file__).resolve().parents[3]
    if str(out_path).startswith(str(repo_root)):
        sys.exit(f"REFUSED: output path {out_path} is inside the repository ({repo_root})")

    sql = args.sql.read_text(encoding="utf-8")
    creds = get_credentials()
    client = bigquery.Client(project=args.project, credentials=creds)

    # 1. Dry run guardrail
    dry_cfg = bigquery.QueryJobConfig(dry_run=True, use_query_cache=False)
    dry_job = client.query(sql, job_config=dry_cfg)
    dry_bytes = int(dry_job.total_bytes_processed or 0)
    print(f"Dry-run totalBytesProcessed: {dry_bytes:,} bytes ({dry_bytes / 1e9:.3f} GB)", flush=True)
    if dry_bytes > MAX_BYTES:
        sys.exit(f"STOP: dry-run bytes {dry_bytes:,} exceeds 100 GB guardrail ({MAX_BYTES:,})")

    # 2. Execute single read-only query
    t0 = time.time()
    job = client.query(sql, job_config=bigquery.QueryJobConfig(use_query_cache=True))
    print(f"Started query job: {job.job_id}", flush=True)
    row_iter = job.result()
    t_query = time.time() - t0
    dest = job.destination
    print(
        f"Query DONE in {t_query:.1f}s | rows={row_iter.total_rows:,} | "
        f"bytes_processed={job.total_bytes_processed:,} | bytes_billed={job.total_bytes_billed:,} | "
        f"dest={dest.project}.{dest.dataset_id}.{dest.table_id}",
        flush=True,
    )

    # 3. Stream via BigQuery Storage Read API into zstd Parquet
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".parquet.tmp")
    bqstorage_client = bigquery_storage.BigQueryReadClient(credentials=creds)

    writer = None
    total_rows = 0
    min_fy = None
    max_fy = None
    naics_non_empty = 0
    psc_non_empty = 0
    t_dl0 = time.time()

    try:
        for batch in row_iter.to_arrow_iterable(bqstorage_client=bqstorage_client):
            cols = batch.schema.names
            if cols != EXPECTED_COLUMNS:
                raise RuntimeError(f"Unexpected columns: {cols} != {EXPECTED_COLUMNS}")
            if writer is None:
                writer = pq.ParquetWriter(tmp_path, batch.schema, compression="zstd", compression_level=3)
            writer.write_batch(batch)
            total_rows += batch.num_rows

            fy_col = batch.column("fiscal_year")
            for val in fy_col.to_pylist():
                if val is not None:
                    if min_fy is None or val < min_fy:
                        min_fy = val
                    if max_fy is None or val > max_fy:
                        max_fy = val

            # Quick non-empty counts
            naics_non_empty += sum(1 for v in batch.column("naics_code").to_pylist() if v)
            psc_non_empty += sum(1 for v in batch.column("psc_code").to_pylist() if v)

            if total_rows % 1_000_000 < batch.num_rows:
                print(f"  streamed {total_rows:,} rows ({time.time() - t_dl0:.1f}s)", flush=True)
    finally:
        if writer is not None:
            writer.close()

    if min_fy is None or max_fy is None or min_fy < 2018 or max_fy > 2025:
        raise RuntimeError(f"Fiscal year guardrail violated: min_fy={min_fy}, max_fy={max_fy}")

    tmp_path.replace(out_path)
    t_dl = time.time() - t_dl0
    file_size = out_path.stat().st_size
    digest = sha256_file(out_path)

    meta = {
        "job_id": job.job_id,
        "sql_path": str(args.sql),
        "out_path": str(out_path),
        "dry_run_bytes": dry_bytes,
        "total_bytes_processed": int(job.total_bytes_processed or 0),
        "total_bytes_billed": int(job.total_bytes_billed or 0),
        "row_count": total_rows,
        "naics_non_empty": naics_non_empty,
        "psc_non_empty": psc_non_empty,
        "min_fiscal_year": min_fy,
        "max_fiscal_year": max_fy,
        "columns": EXPECTED_COLUMNS,
        "file_size_bytes": file_size,
        "sha256": digest,
        "query_seconds": round(t_query, 2),
        "download_seconds": round(t_dl, 2),
    }
    args.meta_out.parent.mkdir(parents=True, exist_ok=True)
    args.meta_out.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(meta, indent=2), flush=True)


if __name__ == "__main__":
    main()
