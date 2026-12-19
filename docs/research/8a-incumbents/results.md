# Mindy Institute Study 9: 8(a) Incumbents — Query Results

## Run Metadata

- **Branch:** `origin/claude/study-8a-incumbents`
- **Commit:** `4d7986e7daa573b1ceeec42f2bd14a3cd0bfa5ac` (`4d7986e7d`)
- **SQL File:** `docs/research/8a-incumbents/count.sql` (run unmodified)
- **Run Date:** 2026-12-14
- **Database Target:** Production Supabase (`krpyelfrbicmvsmwovti`)
- **Transaction Mode:** Both Query 1 and Query 2 ran inside `BEGIN READ ONLY; ... ROLLBACK;` (`BEGIN` -> `SELECT` -> `ROLLBACK`)
- **Errors:** None

---

## Query 1 (59 rows)

| status_8a | award_form | final_period | size_for_naics | registration | tag_source | contracts | incumbents | no_obligation | obligated_musd | excluded_incumbents | oldest_sam_sync | newest_sam_sync |
| :--- | :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- |
| 8a_ended | ALL | ALL | ALL | active | ALL | 503 | 278 | 0 | 2410.9 | 0 | 2026-11-27 | 2026-12-14 |
| 8a_ended | ALL | ALL | ALL | ALL | ALL | 536 | 294 | 0 | 2526.6 | 0 | 2026-08-25 | 2026-12-14 |
| 8a_ended | ALL | ALL | ALL | ALL | type | 536 | 294 | 0 | 2526.6 | 0 | 2026-08-25 | 2026-12-14 |
| 8a_ended | ALL | ALL | ALL | not_active | ALL | 33 | 16 | 0 | 115.7 | 0 | 2026-08-25 | 2026-11-27 |
| 8a_ended | ALL | ALL | exception | ALL | ALL | 61 | 38 | 0 | 300.2 | 0 | 2026-11-27 | 2026-11-27 |
| 8a_ended | ALL | ALL | not_small | ALL | ALL | 69 | 34 | 0 | 636.1 | 0 | 2026-11-27 | 2026-12-09 |
| 8a_ended | ALL | ALL | small | ALL | ALL | 323 | 201 | 0 | 1081.8 | 0 | 2026-08-25 | 2026-12-14 |
| 8a_ended | ALL | ALL | unknown | ALL | ALL | 83 | 52 | 0 | 508.5 | 0 | 2026-11-27 | 2026-11-27 |
| 8a_ended | ALL | unknown | ALL | ALL | ALL | 536 | 294 | 0 | 2526.6 | 0 | 2026-08-25 | 2026-12-14 |
| 8a_ended | order | ALL | ALL | ALL | ALL | 115 | 86 | 0 | 620.9 | 0 | 2026-11-27 | 2026-12-14 |
| 8a_ended | order | unknown | ALL | ALL | ALL | 115 | 86 | 0 | 620.9 | 0 | 2026-11-27 | 2026-12-14 |
| 8a_ended | standalone | ALL | ALL | ALL | ALL | 421 | 242 | 0 | 1905.7 | 0 | 2026-08-25 | 2026-12-14 |
| 8a_ended | standalone | unknown | ALL | ALL | ALL | 421 | 242 | 0 | 1905.7 | 0 | 2026-08-25 | 2026-12-14 |
| ALL | ALL | ALL | ALL | ALL | ALL | 2482 | 1388 | 0 | 16459.9 | 0 | 2026-08-25 | 2026-12-14 |
| label_only_8a | ALL | ALL | ALL | active | ALL | 37 | 18 | 0 | 128.6 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | ALL | ALL | ALL | ALL | ALL | 37 | 18 | 0 | 128.6 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | ALL | ALL | ALL | ALL | type | 37 | 18 | 0 | 128.6 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | ALL | ALL | exception | ALL | ALL | 5 | 4 | 0 | 28.7 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | ALL | ALL | not_small | ALL | ALL | 3 | 3 | 0 | 10.6 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | ALL | ALL | small | ALL | ALL | 26 | 15 | 0 | 82.0 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | ALL | ALL | unknown | ALL | ALL | 3 | 3 | 0 | 7.4 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | ALL | unknown | ALL | ALL | ALL | 37 | 18 | 0 | 128.6 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | order | ALL | ALL | ALL | ALL | 5 | 4 | 0 | 14.0 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | order | unknown | ALL | ALL | ALL | 5 | 4 | 0 | 14.0 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | standalone | ALL | ALL | ALL | ALL | 32 | 16 | 0 | 114.7 | 0 | 2026-11-27 | 2026-11-27 |
| label_only_8a | standalone | unknown | ALL | ALL | ALL | 32 | 16 | 0 | 114.7 | 0 | 2026-11-27 | 2026-11-27 |
| no_8a_anywhere | ALL | ALL | ALL | active | ALL | 554 | 325 | 0 | 6664.0 | 0 | 2026-08-25 | 2026-12-12 |
| no_8a_anywhere | ALL | ALL | ALL | ALL | ALL | 569 | 335 | 0 | 6696.2 | 0 | 2026-08-25 | 2026-12-12 |
| no_8a_anywhere | ALL | ALL | ALL | ALL | type | 569 | 335 | 0 | 6696.2 | 0 | 2026-08-25 | 2026-12-12 |
| no_8a_anywhere | ALL | ALL | ALL | not_active | ALL | 15 | 10 | 0 | 32.2 | 0 | 2026-11-27 | 2026-11-27 |
| no_8a_anywhere | ALL | ALL | exception | ALL | ALL | 65 | 56 | 0 | 639.8 | 0 | 2026-11-27 | 2026-12-12 |
| no_8a_anywhere | ALL | ALL | not_small | ALL | ALL | 145 | 79 | 0 | 4406.8 | 0 | 2026-11-27 | 2026-12-12 |
| no_8a_anywhere | ALL | ALL | small | ALL | ALL | 270 | 181 | 0 | 1104.4 | 0 | 2026-08-25 | 2026-12-12 |
| no_8a_anywhere | ALL | ALL | unknown | ALL | ALL | 89 | 62 | 0 | 545.2 | 0 | 2026-11-27 | 2026-12-03 |
| no_8a_anywhere | ALL | unknown | ALL | ALL | ALL | 569 | 335 | 0 | 6696.2 | 0 | 2026-08-25 | 2026-12-12 |
| no_8a_anywhere | order | ALL | ALL | ALL | ALL | 182 | 135 | 0 | 4571.3 | 0 | 2026-11-27 | 2026-12-12 |
| no_8a_anywhere | order | unknown | ALL | ALL | ALL | 182 | 135 | 0 | 4571.3 | 0 | 2026-11-27 | 2026-12-12 |
| no_8a_anywhere | standalone | ALL | ALL | ALL | ALL | 387 | 233 | 0 | 2125.0 | 0 | 2026-08-25 | 2026-12-12 |
| no_8a_anywhere | standalone | unknown | ALL | ALL | ALL | 387 | 233 | 0 | 2125.0 | 0 | 2026-08-25 | 2026-12-12 |
| not_in_our_copy | ALL | ALL | ALL | ALL | ALL | 1 | 1 | 0 | 0.2 | 0 | NULL | NULL |
| not_in_our_copy | ALL | ALL | ALL | ALL | type | 1 | 1 | 0 | 0.2 | 0 | NULL | NULL |
| not_in_our_copy | ALL | ALL | ALL | unknown | ALL | 1 | 1 | 0 | 0.2 | 0 | NULL | NULL |
| not_in_our_copy | ALL | ALL | unknown | ALL | ALL | 1 | 1 | 0 | 0.2 | 0 | NULL | NULL |
| not_in_our_copy | ALL | unknown | ALL | ALL | ALL | 1 | 1 | 0 | 0.2 | 0 | NULL | NULL |
| not_in_our_copy | order | ALL | ALL | ALL | ALL | 1 | 1 | 0 | 0.2 | 0 | NULL | NULL |
| not_in_our_copy | order | unknown | ALL | ALL | ALL | 1 | 1 | 0 | 0.2 | 0 | NULL | NULL |
| still_8a | ALL | ALL | ALL | active | ALL | 1288 | 706 | 0 | 6885.8 | 0 | 2026-11-27 | 2026-12-14 |
| still_8a | ALL | ALL | ALL | ALL | ALL | 1339 | 740 | 0 | 7108.2 | 0 | 2026-08-25 | 2026-12-14 |
| still_8a | ALL | ALL | ALL | ALL | type | 1339 | 740 | 0 | 7108.2 | 0 | 2026-08-25 | 2026-12-14 |
| still_8a | ALL | ALL | ALL | not_active | ALL | 51 | 34 | 0 | 222.3 | 0 | 2026-08-25 | 2026-12-06 |
| still_8a | ALL | ALL | exception | ALL | ALL | 138 | 105 | 0 | 819.7 | 0 | 2026-08-25 | 2026-12-10 |
| still_8a | ALL | ALL | not_small | ALL | ALL | 180 | 79 | 0 | 1653.1 | 0 | 2026-11-27 | 2026-12-10 |
| still_8a | ALL | ALL | small | ALL | ALL | 822 | 519 | 0 | 3841.2 | 0 | 2026-08-25 | 2026-12-14 |
| still_8a | ALL | ALL | unknown | ALL | ALL | 199 | 146 | 0 | 794.2 | 0 | 2026-08-25 | 2026-12-13 |
| still_8a | ALL | unknown | ALL | ALL | ALL | 1339 | 740 | 0 | 7108.2 | 0 | 2026-08-25 | 2026-12-14 |
| still_8a | order | ALL | ALL | ALL | ALL | 192 | 136 | 0 | 1214.5 | 0 | 2026-08-25 | 2026-12-12 |
| still_8a | order | unknown | ALL | ALL | ALL | 192 | 136 | 0 | 1214.5 | 0 | 2026-08-25 | 2026-12-12 |
| still_8a | standalone | ALL | ALL | ALL | ALL | 1147 | 684 | 0 | 5893.6 | 0 | 2026-08-25 | 2026-12-14 |
| still_8a | standalone | unknown | ALL | ALL | ALL | 1147 | 684 | 0 | 5893.6 | 0 | 2026-08-25 | 2026-12-14 |

---

## Query 2 (20 rows)

| contract_id | piid | incumbent_name | incumbent_uei | awarding_sub_agency | naics_code | period_of_performance_current_end | period_of_performance_potential_end | status_8a | last_8a_expiry | award_form | final_period | size_for_naics | registration |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| CONT_AWD_HC104725C4000_9700_-NONE-_-NONE- | HC104725C4000 | SOLVTEK II, LLC | ZTXFZXQGF9B6 | Defense Information Systems Agency | 541611 | 2026-12-15 | NULL | 8a_ended | 2026-09-09 | standalone | unknown | small | active |
| CONT_AWD_N6134025C0019_9700_-NONE-_-NONE- | N6134025C0019 | CHICKASAW AEROSPACE, LLC | LG5PXWCQ4YU5 | Department of the Navy | 541330 | 2027-09-28 | NULL | 8a_ended | 2026-08-28 | standalone | unknown | exception | active |
| CONT_AWD_HT942525P0039_9700_-NONE-_-NONE- | HT942525P0039 | WIDESCOPE CONSULTING & CONTRACTING SERVICES LLC | RC7LHXNMMTZ9 | Defense Health Agency | 541611 | 2027-03-13 | NULL | 8a_ended | 2026-08-06 | standalone | unknown | small | active |
| CONT_AWD_70B02C23P00000387_7014_-NONE-_-NONE- | 70B02C23P00000387 | GENCO GENERAL CONTRACTORS OF PUERTO RICO CORP. | HUZUJR921Q31 | U.S. Customs and Border Protection | 561720 | 2027-08-31 | NULL | 8a_ended | 2025-06-12 | standalone | unknown | small | active |
| CONT_AWD_140R4025C0001_1425_-NONE-_-NONE- | 140R4025C0001 | CF PADILLA LLC | RXBFWL15CSC5 | Bureau of Reclamation | 237990 | 2027-09-30 | NULL | 8a_ended | 2026-09-26 | standalone | unknown | unknown | active |
| CONT_AWD_W912DR22C0047_9700_-NONE-_-NONE- | W912DR22C0047 | SERES ENGINEERING & SERVICES LLC | NBVMXMMBHYU3 | Department of the Army | 562910 | 2027-09-28 | NULL | 8a_ended | 2023-07-15 | standalone | unknown | exception | not_active |
| CONT_AWD_2032H824C00027_2050_-NONE-_-NONE- | 2032H824C00027 | ESSNOVA SOLUTIONS, INC. | JY5MNLLPX1K5 | Internal Revenue Service | 513210 | 2026-12-31 | NULL | 8a_ended | 2026-03-20 | standalone | unknown | small | active |
| CONT_AWD_75A50224C00014_7505_-NONE-_-NONE- | 75A50224C00014 | PRECISE SOFTWARE SOLUTIONS, INC. | QEAYP7YMCXZ7 | Office of the Assistant Secretary for Financial Resources | 541512 | 2027-09-29 | NULL | 8a_ended | 2026-03-11 | standalone | unknown | not_small | active |
| CONT_AWD_FA460824C0001_9700_-NONE-_-NONE- | FA460824C0001 | DIVERSIFIED MANAGEMENT, LLC | TF82TXLV2UY3 | Department of the Air Force | 562111 | 2027-01-04 | NULL | 8a_ended | 2025-11-13 | standalone | unknown | unknown | not_active |
| CONT_AWD_89303024CMA000109_8900_-NONE-_-NONE- | 89303024CMA000109 | STRATIVIA LLC | L7ECBDRNSNM7 | Department of Energy | 541614 | 2027-02-28 | NULL | 8a_ended | 2026-02-25 | standalone | unknown | not_small | active |
| CONT_AWD_W519TC23C2005_9700_-NONE-_-NONE- | W519TC23C2005 | NEMEAN SOLUTIONS, LLC | WKH7G1V7LD43 | Department of the Army | 561110 | 2027-02-23 | NULL | label_only_8a | NULL | standalone | unknown | not_small | active |
| CONT_AWD_75FCMC22C0022_7530_-NONE-_-NONE- | 75FCMC22C0022 | ANALYTICA LLC | WUSTCRNJKLT6 | Centers for Medicare and Medicaid Services | 541611 | 2026-12-19 | NULL | label_only_8a | NULL | standalone | unknown | not_small | active |
| CONT_AWD_75FCMC24C0030_7530_-NONE-_-NONE- | 75FCMC24C0030 | EPATHUSA, INC. | XVL2NFSFYJQ4 | Centers for Medicare and Medicaid Services | 541611 | 2027-03-12 | NULL | label_only_8a | NULL | standalone | unknown | small | active |
| CONT_AWD_W9124925CA026_9700_-NONE-_-NONE- | W9124925CA026 | NEMEAN SOLUTIONS, LLC | WKH7G1V7LD43 | Department of the Army | 561210 | 2027-03-31 | NULL | label_only_8a | NULL | standalone | unknown | small | active |
| CONT_AWD_W911QX25C0006_9700_-NONE-_-NONE- | W911QX25C0006 | NEMEAN SOLUTIONS, LLC | WKH7G1V7LD43 | Department of the Army | 541620 | 2027-04-30 | NULL | label_only_8a | NULL | standalone | unknown | small | active |
| CONT_AWD_31310024C0015_3100_-NONE-_-NONE- | 31310024C0015 | MIAMI TECHNOLOGY SOLUTIONS, LLC | N59MYGDJ5B77 | Nuclear Regulatory Commission | 541519 | 2027-07-14 | NULL | label_only_8a | NULL | standalone | unknown | exception | active |
| CONT_AWD_70Z02322CBNCR0001_7008_-NONE-_-NONE- | 70Z02322CBNCR0001 | MIAMI TECHNOLOGY SOLUTIONS, LLC | N59MYGDJ5B77 | U.S. Coast Guard | 541990 | 2027-07-28 | NULL | label_only_8a | NULL | standalone | unknown | not_small | active |
| CONT_AWD_68HERD24C0009_6800_-NONE-_-NONE- | 68HERD24C0009 | CHENEGA SERVICES & FEDERAL SOLUTIONS, LLC | YN3KSHRHEMM1 | Environmental Protection Agency | 541512 | 2027-05-31 | NULL | label_only_8a | NULL | standalone | unknown | small | active |
| CONT_AWD_70RCSJ23P00000031_7001_-NONE-_-NONE- | 70RCSJ23P00000031 | MIAMI TECHNOLOGY SOLUTIONS, LLC | N59MYGDJ5B77 | Office of Procurement Operations | 493190 | 2027-09-19 | NULL | label_only_8a | NULL | standalone | unknown | unknown | active |
| CONT_AWD_HT001125C0062_9700_-NONE-_-NONE- | HT001125C0062 | INNOVATUS TECHNOLOGY CONSULTING | FQDQTL1F3LT7 | Defense Health Agency | 541511 | 2027-02-08 | NULL | label_only_8a | NULL | standalone | unknown | small | active |
