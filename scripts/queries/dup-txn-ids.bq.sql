-- @title  Duplicated awards transactions
-- @about  txn_ids stored more than once in the awards warehouse: keys, extra rows, and the obligation they double-count. 140 / 140 / $38,462,048.71 on 2026-11-29 before the pinned cleanup (#2670); 0 after it.
SELECT COUNT(*) AS dup_keys,
       SUM(n - 1) AS extra_rows,
       ROUND(SUM(extra_obligation), 2) AS extra_obligation
FROM (
  SELECT txn_id, COUNT(*) AS n, SUM(obligation_amount) - ANY_VALUE(obligation_amount) AS extra_obligation
  FROM `market-assasin.usaspending.awards`
  WHERE txn_id IS NOT NULL AND txn_id != ''
  GROUP BY txn_id
  HAVING COUNT(*) > 1
)
