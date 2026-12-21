# Mindy Institute Study 9 Follow-Up: Explaining the `no_8a_anywhere` Contracts — Query Results

## Run Metadata
- **Origin Commit:** `a9c80552827e4a0f9e8b23ec216dbcce68eaab2c`
- **SQL File:** `docs/research/8a-incumbents/explain-569.sql` (commit `182977a3278b2675b2c677640bbc9f4a2aed0fe0`, run unmodified)
- **Run Timestamp (UTC):** 2026-12-19T19:37:15.677Z
- **Database Target:** Production Supabase (`krpyelfrbicmvsmwovti`)
- **Transaction Mode:** Queries A, B, C, and D each ran inside `BEGIN READ ONLY; ... ROLLBACK;`
- **Errors:** None

## Query A: Candidate Explanations (8 rows)

| explanation | contracts | incumbents | obligated_musd | of_contracts | no_start_date |
| :--- | :--- | :--- | :--- | :--- | :--- |
| no_cert_records | 514 | 305 | 6527.9 | 560 | 0 |
| none_of_the_five_signals | 285 | 183 | 1300.8 | 560 | 0 |
| order_under_vehicle | 178 | 133 | 4516.8 | 560 | 0 |
| not_small | 144 | 79 | 4398.1 | 560 | 0 |
| other_certs_only | 46 | 28 | 109.7 | 560 | 0 |
| jv_name | 22 | 21 | 156.4 | 560 | 0 |
| started_pre_2021 | 12 | 12 | 335.0 | 560 | 0 |
| enriched_only | 0 | 0 | NULL | 560 | 0 |

## Query B: Top 15 Parent Vehicles (15 rows)

| parent_piid | contracts | incumbents | obligated_musd | an_agency |
| :--- | :--- | :--- | :--- | :--- |
|  | 2 | 2 | 1337.4 | Centers for Medicare and Medicaid Services |
| HHSM500201600003I | 1 | 1 | 796.2 | Centers for Medicare and Medicaid Services |
| HHSM500201600016I | 1 | 1 | 574.4 | Centers for Medicare and Medicaid Services |
| W52P1J14G0023 | 1 | 1 | 135.0 | Department of the Army |
| HHSM500201600012I | 1 | 1 | 111.5 | Centers for Medicare and Medicaid Services |
| 47QTCB21D0247 | 1 | 1 | 110.4 | Centers for Medicare and Medicaid Services |
| 75FCMC20D0020 | 1 | 1 | 71.1 | Centers for Medicare and Medicaid Services |
| GS00P16BSD1206 | 1 | 1 | 62.9 | National Institutes of Health |
| 75N99019D00015 | 1 | 1 | 54.5 | National Institutes of Health |
| 47QTCA20D002Y | 1 | 1 | 54.4 | Departmental Offices |
| GS35F013DA | 2 | 1 | 44.9 | Centers for Medicare and Medicaid Services |
| 47QTCB21D0044 | 3 | 1 | 41.2 | Federal Acquisition Service |
| HHSN316201200098W | 1 | 1 | 38.3 | Departmental Offices |
| 75FCMC19D0080 | 1 | 1 | 36.8 | Centers for Medicare and Medicaid Services |
| GS00F337GA | 1 | 1 | 34.9 | Centers for Medicare and Medicaid Services |

## Query C: 20-Row Hand-Check Sample (20 rows)

| contract_id | piid | incumbent_name | incumbent_uei | awarding_sub_agency | naics_code | period_of_performance_start | period_of_performance_current_end | award_form | size_for_naics | tag_source | n_cert_records | certifications |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| CONT_AWD_FA703724C0005_9700_-NONE-_-NONE- | FA703724C0005 | TAUREAN GENERAL SERVICES, INCORPORATED | YJQQWBAJNH58 | Department of the Air Force | 541990 | 2024-03-24 | 2027-03-23 | standalone | small | type | 0 | ["SDVOSB","VOSB"] |
| CONT_AWD_W912EF25C0004_9700_-NONE-_-NONE- | W912EF25C0004 | ENVIRONMENTAL ASSESSMENT SERVICES, LLC | TYBCJ5ENGT67 | Department of the Army | 541690 | 2025-02-12 | 2027-02-04 | standalone | small | type | 0 | [] |
| CONT_AWD_75N98022F00002_7529_75N98022A00037_7529 | 75N98022F00002 | ABT GLOBAL LLC | C9S1NLQ67626 | National Institutes of Health | 541511 | 2022-05-25 | 2027-04-24 | order | unknown | type | 0 | [] |
| CONT_AWD_1605TA25F00023_1605_47QTCB22D0479_4732 | 1605TA25F00023 | SSNTECH JV LLC | VP9HC4HC35N5 | Office of the Assistant Secretary for Administration and Management | 541512 | 2025-07-30 | 2027-05-29 | order | small | type | 0 | [] |
| CONT_AWD_86614923C00003_8600_-NONE-_-NONE- | 86614923C00003 | LIONA ENTERPRISES INC | VF7NT1YFNBN3 | Department of Housing and Urban Development | 561422 | 2023-05-09 | 2027-05-28 | standalone | small | type | 0 | ["WOSB"] |
| CONT_AWD_60RRBH24F1061_6000_47QTCB22D0601_4732 | 60RRBH24F1061 | ICALLIDUS, INC. | QC9BJBM3BB16 | Railroad Retirement Board | 541512 | 2024-07-17 | 2027-07-16 | order | small | type | 0 | ["WOSB"] |
| CONT_AWD_W912KZ24P0006_9700_-NONE-_-NONE- | W912KZ24P0006 | SYNERGY STAFFING INC | LKKMNNFNGKE5 | Department of the Army | 621210 | 2024-03-06 | 2027-03-11 | standalone | small | type | 0 | [] |
| CONT_AWD_140FC124C0035_1448_-NONE-_-NONE- | 140FC124C0035 | TARPAN CONSTRUCTION, LLC | SAHPQ57GPKK4 | U.S. Fish and Wildlife Service | 237990 | 2024-09-03 | 2026-12-31 | standalone | exception | type | 1 | ["WOSB"] |
| CONT_AWD_693JK422CQ00001_6901_-NONE-_-NONE- | 693JK422CQ00001 | CHEROKEE FEDERAL SOLUTIONS, L.L.C. | KLQWW7AB7288 | Immediate Office of the Secretary of Transportation | 541611 | 2022-01-20 | 2027-01-19 | standalone | small | type | 0 | [] |
| CONT_AWD_70T03023F7667N006_7013_GS35F525GA_4732 | 70T03023F7667N006 | XOR SECURITY LLC | NV1MK89XJ2J7 | Transportation Security Administration | 541513 | 2023-04-01 | 2027-03-31 | order | not_small | type | 0 | [] |
| CONT_AWD_68HERC23C0054_6800_-NONE-_-NONE- | 68HERC23C0054 | LAVASTIDA DEVELOPMENT GROUP, L.L.C | M34GPJWKR1K4 | Environmental Protection Agency | 561210 | 2023-10-01 | 2027-03-31 | standalone | small | type | 0 | ["VOSB","SDVOSB"] |
| CONT_AWD_75FCMC23C0023_7530_-NONE-_-NONE- | 75FCMC23C0023 | CAPITOL BRIDGE, LLC | X5FDXGDACHF5 | Centers for Medicare and Medicaid Services | 524298 | 2023-06-12 | 2027-03-11 | standalone | not_small | type | 0 | [] |
| CONT_AWD_1333BJ23C00281002_1344_-NONE-_-NONE- | 1333BJ23C00281002 | HALVIK LLC | VMRTJLWMQRH7 | U.S. Patent and Trademark Office | 541512 | 2023-03-03 | 2027-02-28 | standalone | not_small | type | 0 | [] |
| CONT_AWD_75F40123P00132_7524_-NONE-_-NONE- | 75F40123P00132 | THE SEVERSON GROUP LLC | L568Q8BV2N23 | Food and Drug Administration | 561720 | 2023-06-09 | 2027-06-18 | standalone | small | type | 0 | ["SDVOSB","VOSB"] |
| CONT_AWD_HT001122C0009_9700_-NONE-_-NONE- | HT001122C0009 | D7, LLC | MKDBBAKLTE96 | Defense Health Agency | 541611 | 2022-02-15 | 2027-02-28 | standalone | unknown | type | 0 | [] |
| CONT_AWD_75N92023F00024_7529_47QTCB22D0044_4732 | 75N92023F00024 | IMMERSIVE CONCEPTS L.L.C. | JKFKV8NBQCH3 | National Institutes of Health | 541512 | 2022-11-15 | 2027-11-14 | order | small | type | 0 | [] |
| CONT_AWD_19AQMM22F4237_1900_47QTCB22D0626_4732 | 19AQMM22F4237 | EMINENT IT LLC | H8HKW25QSBK5 | Department of State | 541512 | 2022-09-30 | 2027-09-29 | order | small | type | 0 | ["VOSB","SDVOSB"] |
| CONT_AWD_W912HN22F1029_9700_W912HN18D1005_9700 | W912HN22F1029 | LG2-QRI JV LLC | JNNGGZ8UX165 | Department of the Army | 562910 | 2022-08-17 | 2027-08-10 | order | exception | type | 0 | [] |
| CONT_AWD_68HERC24F0495_6800_68HERC24A0015_6800 | 68HERC24F0495 | TTW SOLUTIONS, INC. | CGMEE5V9L6F6 | Environmental Protection Agency | 541611 | 2024-09-03 | 2027-07-28 | order | small | type | 0 | ["WOSB"] |
| CONT_AWD_75N99023F00004_7529_75N99020D00008_7529 | 75N99023F00004 | HDR ARCHITECTURE, INC. | GD2TRUN9P161 | National Institutes of Health | 541330 | 2023-09-29 | 2027-12-01 | order | exception | type | 0 | [] |

## Query D: Dated 8(a) Certification Expiry Years Across `sam_entities` (33 rows)

| expiry_year | records | firms |
| :--- | :--- | :--- |
| 1997 | 1 | 1 |
| 2000 | 1 | 1 |
| 2001 | 6 | 6 |
| 2002 | 4 | 4 |
| 2004 | 2 | 2 |
| 2006 | 1 | 1 |
| 2007 | 3 | 3 |
| 2010 | 2 | 2 |
| 2011 | 2 | 2 |
| 2012 | 2 | 2 |
| 2013 | 6 | 6 |
| 2014 | 1 | 1 |
| 2015 | 4 | 4 |
| 2016 | 2 | 2 |
| 2017 | 2 | 2 |
| 2018 | 8 | 8 |
| 2019 | 7 | 7 |
| 2020 | 5 | 5 |
| 2021 | 29 | 29 |
| 2022 | 249 | 249 |
| 2023 | 278 | 278 |
| 2024 | 151 | 151 |
| 2025 | 269 | 269 |
| 2026 | 877 | 877 |
| 2027 | 567 | 567 |
| 2028 | 320 | 320 |
| 2029 | 563 | 563 |
| 2030 | 920 | 920 |
| 2031 | 453 | 453 |
| 2032 | 348 | 348 |
| 2033 | 692 | 692 |
| 2034 | 61 | 61 |
| NULL | 33 | 33 |
