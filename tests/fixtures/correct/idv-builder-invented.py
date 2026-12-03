# Verbatim idv() from src/lib/mrr/__fixtures__/regression/build-fixtures.py
# as of 3e46d6f (MRR-09). The live helper may be corrected later; this copy stays
# the invalid example the self-test requires.
def idv(n, agency, sub, naics, amount, end, recipient):
    return {
        'awardId': f'SYNIDV{n:04d}', 'recipientName': recipient, 'recipientUei': uei(800 + n), 'awardAmount': amount,
        'description': 'SYNTHETIC BASE VEHICLE', 'startDate': '2022-01-01', 'endDate': end, 'agency': agency,
        'subAgency': sub, 'naicsCode': naics, 'naicsDescription': '', 'pscCode': '', 'pscDescription': '',
        'recipientState': 'FL', 'popState': 'FL', 'generatedId': f'CONT_IDV_SYNIDV{n:04d}_9700',
        'usaSpendingUrl': f'https://www.usaspending.gov/award/CONT_IDV_SYNIDV{n:04d}_9700',
    }
