# GAO protest outcome test: answer-key spot check

Built from kmisener90/gao-bid-protest-dataset at fc0791030c6bcc2d4c4368a777ab58df4f198f6d. 5659 decisions; labeled {"sustained":151,"denied":1590,"dismissed":173}.

Excluded, by reason:

- text_opening_missing: 1023
- facts_leak: 825
- no_decision_header: 603
- not_a_protest: 513
- no_closing_ruling: 510
- no_ruling_line: 120
- facts_too_short: 75
- text_missing: 52
- text_unrecognized_page: 22
- ruling_closing_disagree: 2

Excluded after GAO's ruling was read, by outcome (shows whether an exclusion rule removes one outcome more than another):

- dismissed: facts_leak 147, facts_too_short 25, no_closing_ruling 34
- denied: facts_leak 598, no_closing_ruling 411, facts_too_short 49, ruling_closing_disagree 2
- sustained: facts_leak 80, no_closing_ruling 65, facts_too_short 1

For each case: does the label match GAO's ruling, and does the input stop before GAO's reasoning?

## Orlans PC (B-420905, 2022-10-25)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: Orlans PC, of Troy, Michigan, protests the terms of request for proposals (RFP) No. 12SAD122R0001, issued by the Department of Agriculture, Rural Development Administration, for nationwide default management services. The protester contends that certain pricing and payment terms are inconsistent with customary commercial practice and unduly restrictive of competition. The agency issued the RFP pur...

Input ends: ...‑61. Services under these line items will be invoiced only upon the government’s receipt of an unencumbered title. RFP at 66 (detailing invoicing schedule for line items X001 and X002). Prior to the deadline for the submission of proposals, Orlans filed this protest challenging the terms of the RFP.

## Insight Technology Solutions, LLC (B-421764.2,B-421764.3,B-421764.5, 2023-09-29)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: Insight Technology Solutions, LLC, of Annapolis, Maryland, protests the issuance of a task order to THOR Solutions, LLC (THOR), of Arlington, Virginia, under task order request for proposals (TORFP) No. 70Z02323R45900001, issued by the Department of Homeland Security, United States Coast Guard (USCG), for contractor support services. Insight asserts that the agency’s proposal evaluation report con...

Input ends: ...s was “relatively minor” and did not justify the price premium of Insight’s proposal or overcome the “demonstrably superior” proposal from THOR under the corporate experience factor. Id. The SSA determined that THOR’s proposal represented the best value to the agency, id., and this protest followed.

## Universal Strategy Group, Inc. (B-409130, 2014-01-27)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: Universal Strategy Group, Inc. (USGI), of Franklin, Tennessee, protests the award of a contract to Alpha Terra Engineering, Inc., of San Antonio, Texas under request for proposals (RFP) No. W912HQ-13-R-0001, issued by the Department of the Army, Corps of Engineers, for various training services supporting the Joint Construction Management System (JCMS).  USGI challenges the agency’s technical eval...

Input ends: ...hly qualified team with exceptional experience in [deleted] to effectively manage the complex requirement of developing training materials to meet each of the Services’ unique needs for transitioning from AFCS to JCMS. Id. at 10. Award was made to Alpha Terra, and this protest followed a debriefing.

## Tetracore, Inc. (B-412535, 2016-01-29)

Label: **dismissed**. GAO's ruling line: "We dismiss the protest."

Input starts: Tetracore, Inc., of Rockville, Maryland, protests the award of a contract to MRIGlobal, Inc., of Kansas City, Missouri, under Broad Agency Announcement (BAA) No. 15DHS-001, issued by the Department of the Interior, Interior Business Center, for research proposals of novel approaches to address emerging, zoonotic, and transboundary animal diseases.  Contending that its proposal was substantially lo...

Input ends: ...earch proposals of novel approaches to address emerging, zoonotic, and transboundary animal diseases.  Contending that its proposal was substantially lower-priced than MRIGlobal’s, Tetracore argues that the agency failed to conduct a cost/technical tradeoff analysis to justify a higher-priced award.

## IT Objects, LLC (B-418012,B-418012.2, 2020-01-02)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: IT Objects, LLC (ITO), a small business concern located in Herndon, Virginia, protests the award of a contract to Ahtna RDI, JV, LLC (ARJV), a small business located in Anchorage, Alaska, under request for proposals (RFP) No. 1305M319RNFFS0008, issued by the Department of Commerce, National Oceanic and Atmospheric Administration (NOAA), for information technology services including software develo...

Input ends: ...JV’s technical superiority warranted its higher price, and that its proposal thus represented the best value to the government.  NOAA made award to ARJV on September 13.  Id. at 22; AR, Tab 38, Notice of Award.  After requesting and receiving a debriefing, ITO protested to our office.  COS at 18‑19.

## Rotech Healthcare, Inc. (B-410203,B-410203.3, 2014-11-05)

Label: **denied**. GAO's ruling line: "We deny the protest."

Input starts: Rotech Healthcare, Inc., of Orlando, Florida, protests the award of a contract to Community Surgical Supply, of Toms River, New Jersey, under request for proposals (RFP) No. VA241-14-R-0003, issued by the Department of Veterans Affairs (VA) for home respiratory services. The protester challenges the agency’s evaluation of proposals. The RFP, issued on January 17, 2014, sought a contractor to provi...

Input ends: ...as representing the best value to the government and awarded it a contract on July 31. By letter dated August 1, the VA notified Rotech of the award to Community Surgical. The protester timely requested a debriefing, which the agency provided on August 7. Rotech protested to our Office on August 11.

## Nu-Way Security and Investigative Services, Inc. (B-414988.2, 2017-10-20)

Label: **denied**. GAO's ruling line: "We deny the protest."

Input starts: Nu-Way Security and Investigative Services, Inc., of Victorville, California, protests the elimination of its quotation from the competition under request for quotations (RFQ) No. HSCEDM-17-Q-00003, issued by the Department of Homeland Security, U.S. Immigration and Customs Enforcement (ICE), to provide armed and unarmed detention officer services in California.  The protester asserts that the age...

Input ends: ...ponded that amendment 2 was posted on the GSA eBuy website, the modification description clearly stated changes were made to the pricing spreadsheet, and other offerors were able to download and submit the revised pricing spreadsheet.  Id., Tab 14, Agency Letter to Protester.  This protest followed.

## Lulus Ostrich Ranch (B-408993.2, 2014-02-21)

Label: **denied** (mixed ruling). GAO's ruling line: "We dismiss in part, and deny in part, the protest.[1]"

Input starts: Lulus Ostrich Ranch of San Marcos, Texas, protests the issuance of a purchase order to Durham Communications, Inc., of Mesa, Arizona, by the Department of the Interior, National Park Service (NPS), under request for quotations (RFQ) No. 513027 for the design and implementation of a turnkey radio system to deliver voice (radio) to NPS areas on the islands and surrounding waters of Ta’u and Ofu in A...

Input ends: ...f FedBid permitted bidders to submit unreasonably low prices. AR, Tab 16, Lulus First Agency-Level Protest (Sept. 26, 2013); Tab 17, Lulus Second Agency-Level Protest (Sept. 27, 2013). After its agency-level protests were denied on November 8, Lulus filed this protest with our Office on November 14.

## The Bionetics Corporation (B-419727, 2021-07-13)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: The Bionetics Corporation, of Yorktown, Virginia, protests the award of a contract to AB International Services, LLC (ABIS), of Vienna, Virginia, under request for proposals (RFP) No. FA2263-20-R-0002, issued by the Department of the Air Force for metrology and technical writing services in support of the Air Force Metrology and Calibration (AFMETCAL) program.  Agency Report (AR), Tab 4, Performan...

Input ends: ...e technical and past performance factors, the advantages of Bionetics’s proposal when compared to ABIS’s did not justify an 18 percent, or $32 million, price premium.  Id.  Bionetics requested a debriefing, which was held between March 22 and March 31, 2021, and this protest followed.  COS at 22-23.

## DirectViz Solutions, LLC (B-418706,B-418706.2, 2020-08-07)

Label: **denied**. GAO's ruling line: "We deny the protest."

Input starts: DirectViz Solutions, LLC (DirectViz), a small business of Chantilly, Virginia, protests the issuance of a task order to Exeter Information Technology Services, LLC (Exeter), a small business of Gaithersburg, Maryland, under solicitation No. 307595, issued by the Department of the Army for enterprise information technology (IT) support services.  The protester challenges various aspects of the Army...

Input ends: ...s “high level of service” was worth the price premium ($54.6 million versus $43.8 million) compared to DirectViz's proposal.  Id. The agency notified DirectViz of the award to Exeter.  COS/MOL at 11. The agency then provided DirectViz with a debriefing, and this protest followed.  See Id. at 11, 24.

## Excelsior Ambulance Service, Inc. (B-421948, 2023-09-27)

Label: **dismissed**. GAO's ruling line: "We dismiss the protest because, as filed with our Office, it does not establish a valid basis for challenging the agency’s actions."

Input starts: Excelsior Ambulance Service, Inc. (EAS), a service-disabled veteran-owned small business (SDVOSB) located in Ludowici, Georgia, protests the actions of the Department of Veterans Affairs (VA) in connection with request for proposals (RFP) No. 36C24723R0003, issued by the VA to obtain advanced life support and stretcher van transportation services. EAS, the incumbent contractor, contends that it in...

Input ends: ...ces. EAS, the incumbent contractor, contends that it intended to submit a proposal for the “follow-on” contract but was unable to do so because the SAM.gov system failed to provide notification of the solicitation posting and the agency otherwise failed to notify it that the solicitation was posted.

## Strategy Consulting Team, LLC (B-418512, 2020-06-02)

Label: **denied**. GAO's ruling line: "We deny the protest."

Input starts: Strategy Consulting Team, LLC (SCT), of Fairfax, Virginia, protests the award of a task order to Serco, Inc., of Herndon, Virginia, under request for proposals (RFP) No. W15QKN-20-R-0019, issued by the Department of the Army for analytic, management, and advisory services in support of the Army’s civilian readiness and talent management (CRTM) efforts.  The protester contends that the Army conduct...

Input ends: ...feasible approach for the successful execution of the task order.  Id. at 3.  The TOEB concluded that SCT’s proposal was ineligible for award.  Id. On February 12, the Army issued the task order to Serco in the amount of $30,493,313.  AR, Tab 15, Notice of Unsuccessful Offer.  This protest followed.

## AdvanceMed Corporation (B-415062,B-415062.2, 2017-11-17)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: AdvanceMed Corporation, of Reston, Virginia, protests the issuance of a task order to Safeguard Services LLC, of Plano, Texas, under task order request for proposals (RFP) No. HHSM-500-2017-RFP-0044, issued by the Department of Health and Human Services (HHS), Centers for Medicare and Medicaid Services (CMS), to conduct program integrity audit and investigation work across Medicare and Medicaid op...

Input ends: ...etween Safeguard and the other remaining offeror.  Id. at 10-13.  As a result, as between the three offerors, the CO found that Safeguard's proposal represented the best value to the government.  Id. at 13. AdvanceMed was notified of the award and debriefed on August 4, 2017.  This protest followed.

## Cybermedia Technologies, Inc. d/b/a CTEC (B-413156.25, 2017-04-06)

Label: **denied**. GAO's ruling line: "We deny the protest."

Input starts: Cybermedia Technologies, Inc., d/b/a CTEC, a small business of Reston, Virginia, challenges the elimination of its proposal from consideration for award under request for proposals (RFP) No. GS02Q15CRR0002 (frequently referred to as the Human Capital and Training Solutions Small Business (HCaTS SB) solicitation), issued by the General Services Administration (GSA) to provide training and developme...

Input ends: ... 3.  Id. Subsequently, GSA notified CTEC that its offer was eliminated from the competition because the agency could not validate that four REPs were performed within the pool 2 NAICS codes, as required by the solicitation.  AR, Exh. 5-1, Letter to Unsuccessful Offeror.  CTEC protests that decision.

## Peraton, Inc. (B-420918.2,B-420918.3, 2022-12-08)

Label: **denied**. GAO's ruling line: "We deny the protest."

Input starts: Peraton, Inc., the incumbent contractor, of Herndon, Virginia, protests the issuance of a task order to Leidos, Inc., of Reston, Virginia, under request for task order proposals (RFTOP) No. 28321322Q00000160, issued by the Social Security Administration (SSA) for information technology (IT) infrastructure support services. Peraton argues that the SSA unreasonably evaluated proposals, and improperl...

Input ends: ...the better value since, as noted, neither proposal had a technical advantage, and because Leidos’s proposed price was 24 percent lower than Peraton’s proposed price. Id. at 22. After receiving its debriefing and learning that its proposal was unsuccessful, Peraton filed this protest with our Office.

## Cubic Applications, Inc. (B-411305,B-411305.2, 2015-07-09)

Label: **sustained** (mixed ruling). GAO's ruling line: "We deny the protest in part and sustain it in part."

Input starts: Cubic Applications, Inc., of San Diego, California, protests the issuance of a task order to Science Applications International Corporation (SAIC), of McLean, Virginia, by the Department of the Air Force under request for proposals (RFP) No. FA4890-12-D-00XX-0065 for program security support services.  Cubic argues that the Air Force improperly evaluated its proposal as exceptionally low in price,...

Input ends: ...227,541.20 Id. at 28; Contracting Officer’s Statement at 11. Cubic’s technical proposal was ultimately rated acceptable after final proposal revisions.  AR, exh. 28b, Final PAR, at 29.  However, SAIC was selected for award as the lowest-priced, technically acceptable offeror.  This protest followed.

## Hi-Tech Bed Systems Corporation (B-416972,B-416972.2, 2019-01-16)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: Hi-Tech Bed Systems Corporation, a woman-owned small business located in Wheatland, Wyoming, challenges the issuance of a General Services Administration (GSA) Federal Supply Schedule (FSS) order to Chicago American Manufacturing LLC, a small business located in Chicago, Illinois, under request for quotations (RFQ) No. W912DY-18-T-0175, issued by the Department of the Army for the provision of lif...

Input ends: ...nt to Chicago American, in the amount of $4,117,372. Vendor #2's quotation was the second-lowest priced, while Hi-Tech's quotation, which was more than double the price of Vendor #2's quotation, was the third lowest.1 All three vendors were found to be technically acceptable.2 This protest followed.

## A-P-T Research, Inc. (B-414825,B-414825.2, 2017-09-27)

Label: **denied** (mixed ruling). GAO's ruling line: "We deny the protest in part and dismiss the protest in part."

Input starts: A-P-T Research, Inc. (APT), of Huntsville, Alabama, protests the award of a contract to Bastion Technologies, Inc. (Bastion), of Houston, Texas, by the National Aeronautics and Space Administration (NASA), under request for proposals (RFP) No. NNM16577788R.  The agency sought safety and mission assurance services (SMAS) for the Marshall Space Flight Center in Huntsville, Alabama, the Michoud Assem...

Input ends: ...factor that enhance the potential for successful contract performance . . . [these were not] worthy of the higher cost associated with the APT proposal."  Id. at 3594.  The agency made award to Bastion as the offeror with the proposal offering the best value, and this protest followed.  Id. at 3598.

## Westwind Computer Products, Inc. (B-420119, 2021-12-08)

Label: **sustained**. GAO's ruling line: "We sustain the protest."

Input starts: Westwind Computer Products, Inc., a small business of Albuquerque, New Mexico, protests the terms of request for quotations (RFQ) No. 12314421Q0078, issued by the United States Department of Agriculture (USDA) in anticipation of a task order for enterprise business solutions licenses and software assurance to support the agency’s enterprise business requirements.  Westwind asserts that the agency’...

Input ends: ...Executive and Legislative requirements.”  Id. The agency issued the undated solicitation on August 24, with a closing date of August 31.  Contracting Officer’s Statement at 1; see RFQ at 1.  Westwind timely filed this protest with our Office prior to the August 31 deadline for receipt of quotations.

## Consultech Environmental, LLC (B-416003, 2018-05-04)

Label: **denied**. GAO's ruling line: "We deny the protest."

Input starts: Consultech Environmental, LLC, a small business of Cary, North Carolina, protests its failure to receive a contract award under request for proposals (RFP) No. W912HN-14-R-0019, issued by the Department of the Army, U.S. Army Corps of Engineers, Savannah District for a multiple-award task order contract (MATOC) to provide various environmental services.  Consultech argues that the agency unreasona...

Input ends: ...7 Aerostar SES LLC Good Good Substantial Confidence $93,351 CTI-TPMC Environmental Services LLC Outstanding Outstanding Substantial Confidence $99,325 Consultech Acceptable Acceptable Satisfactory Confidence $85,184 Id. at 9, 21.  After receiving a debriefing, Consultech filed the following protest.
