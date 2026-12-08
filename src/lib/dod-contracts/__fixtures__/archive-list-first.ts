/**
 * Real multiple-award paragraphs from the public war.gov contract announcement archive
 * (docs/research/dod-announcements/raw, FY2015-FY2027), each in the form
 * "Company,* City, State (PIID); Company2, City, State (PIID); ... <verb phrase> a $X ...".
 * Kept verbatim as fixtures; `legacy` records what the parser did with the shape before the verb list grew.
 */
export interface ListFirstFixture {
  date: string;
  verb: string;
  legacy: 'unparsed' | 'parsed';
  firms: string[];
  amount: number | null;
  text: string;
}

export const LIST_FIRST: ListFirstFixture[] = [
  {
    date: "2020-02-13",
    verb: "are each being awarded",
    legacy: "unparsed",
    firms: ["Ranco Construction Inc.", "Flagship Contracting Inc.", "Eastern Construction & Electric Inc."],
    amount: 66000000,
    text: "Ranco Construction Inc., Southampton, New Jersey (FA4484-20-D-0012); Flagship Contracting Inc., South Plainfield, New Jersey (FA4484-20-D-0013); and Eastern Construction & Electric Inc., Wrightstown, New Jersey (FA4484-20-D-0014), are each being awarded a ceiling, firm-fixed-price, indefinite-delivery/indefinite-quantity contract for underground utilities for $66,000,000. The contractors will provide all plant, labor, equipment, tools, supplies and materials to perform work necessary for replacement, repair and improvement for underground utilities. Work will be performed at Joint Base McGuire-Dix-Lakehurst, New Jersey, and is expected to be completed by Aug. 12, 2025. This award is the result of a competitive acquisition and seven offers were received. Fiscal 2020 operations and maintenance will fund the contract using individual task orders with no funds being obligated at the time of award. The 87th Contracting Squadron, Joint Base McGuire-Dix-Lakehurst, New Jersey, is the contracting activity.",
  },
  {
    date: "2017-12-21",
    verb: "will share in",
    legacy: "unparsed",
    firms: ["Robert and Co.", "Thermal Engineering Corp.", "Mechanical Enterprises Inc."],
    amount: 9900000,
    text: "Robert and Co.,* (W9128A-18-D-0001); Thermal Engineering Corp.,* (W9128A-18-D-0002); and Mechanical Enterprises Inc.,* (W9128A-18-D-0003), will share in a $9,900,000 hybrid (firm-fixed-price) contract for the design of miscellaneous projects in the Pacific region. Bids were solicited via the Internet with nine received. Work locations and funding will be determined with each order, with an estimated completion date of Dec. 20, 2022. U.S. Army Corps of Engineers, Honolulu, Hawaii, is the contracting activity.",
  },
  {
    date: "2017-06-30",
    verb: "have each been awarded a combined",
    legacy: "unparsed",
    firms: ["SA Technical Services Inc.", "Advanced Concepts Enterprises Inc.", "Streamline Defense LLC"],
    amount: 12000000,
    text: "SA Technical Services Inc., Niceville, Florida (FA0021-15-D-0001); Advanced Concepts Enterprises Inc., Shalimar, Florida (FA0021-15-D-0002); and Streamline Defense LLC, Tampa, Florida (FA0021-15-D-0003), have each been awarded a combined $12,000,000 modification (P00004) to a previously indefinite-delivery/indefinite-quantity contract for Systems Engineering and Technical Assistance (SETA) V services. This modification increases the ceiling amount of the original contract. Performance locations will be determined on individual task orders. Work is expected to be complete by Aug. 11, 2020. Funds will be obligated on individual task orders. Air Force Installation Contracting Agency, Hurlburt Field, Florida, is the contracting activity.",
  },
  {
    date: "2016-09-19",
    verb: "are being awarded",
    legacy: "unparsed",
    firms: ["Walashek Industrial & Marine Inc.", "QED Systems Inc.", "Delphinus Engineering Inc."],
    amount: 14000000,
    text: "Walashek Industrial & Marine Inc., Tukwila, Washington (N4523A-12-D-0010); QED Systems Inc., Virginia Beach, Virginia (N4523A-12-D-0011); and Delphinus Engineering Inc., Eddystone, Pennsylvania (N4523A-12-D-0012), are being awarded a $14,000,000 modification to a previously awarded firm-fixed-price, indefinite-delivery/indefinite-quantity, multiple award contract to exercise the final option for the accomplishment of marine touch labor support on U.S. naval ships/vessels. Under the terms of the contracts, the companies will compete for individual delivery orders over a five-year period. Work will be performed in Bremerton, Washington, and is expected to be completed by September 2017. No funds will be obligated at the time of award. The Puget Sound Naval Shipyard and Intermediate Maintenance Facility, Bremerton, Washington, is the contracting activity.",
  },
  {
    date: "2022-07-21",
    verb: "are sharing",
    legacy: "unparsed",
    firms: ["Mathews Associates Inc.", "Bren-Tronics Inc.", "Caliber Sales Engineering Inc."],
    amount: 15676053,
    text: "Mathews Associates Inc.,* Sanford, Florida (SPE7LX-22-D-0124); Bren-Tronics Inc.,* Commack, New York (SPE7LX-22-D-0125); and Caliber Sales Engineering Inc.,* Sunrise, Florida (SPE7LX-22-D-0126), are sharing a maximum $15,676,053 firm-fixed-price, indefinite-delivery/indefinite-quantity contract under solicitation SPE7LX-22-R-0042 for storage batteries. These were competitive acquisitions with three responses received. These are three-year base contracts with no option periods. The performance completion date is July 20, 2025. Using military services are Army, Marine Corps, Navy and Air Force. Type of appropriation is fiscal 2022 through fiscal 2025 defense working capital funds. The contracting activity is the Defense Logistics Agency Land and Maritime, Columbus, Ohio.",
  },
  {
    date: "2023-07-31",
    verb: "will compete for each order",
    legacy: "unparsed",
    firms: ["ECS Southeast", "S&ME Inc", "Terracon Consultants"],
    amount: 10000000,
    text: "ECS Southeast, Memphis, Tennessee (W912EQ-23-D-0001); S&ME Inc, Bartlett, Tennessee (W912EQ-23-D-0002); and Terracon Consultants, Bartlett, Tennessee (W912EQ-23-D-0003), will compete for each order of the $10,000,000 firm-fixed-price contract for drilling and testing. Bids were solicited via the internet with four received. Work locations and funding will be determined with each order, with an estimated completion date of July 31, 2028. U.S. Army Corps of Engineers, Memphis, Tennessee, is the contracting activity.",
  },
  {
    date: "2025-12-29",
    verb: "were awarded (control: already parsed)",
    legacy: "parsed",
    firms: ["Buchart Horn", "Michael Baker", "HDR"],
    amount: 30000000,
    text: "Buchart Horn, York, Pennsylvania (W912BU-26-D-A004); Michael Baker, Moon Township, Pennsylvania (W912BU-26-D-A006); and HDR, Omaha, Nebraska (W912BU-26-D-A007), were awarded a $30,000,000 firm-fixed-price contract for architectural and general engineering services. Bids were solicited via the internet with 13 received. Work locations and funding will be determined with each order. The estimated completion date is Dec. 28, 2030. The U.S. Army Corps of Engineers, Philadelphia District, is the contracting activity.",
  },
  {
    date: "2022-05-03",
    verb: "have been awarded (control: already parsed)",
    legacy: "parsed",
    firms: ["Eklutna Construction & Maintenance LLC", "Excel Construction Inc.", "Far North Services LLC", "Kuchar Construction LLC"],
    amount: 30000000,
    text: "Eklutna Construction & Maintenance LLC, Wasilla, Alaska (FA5000-22-D-0017); Excel Construction Inc., Anchorage, Alaska (FA5000-22-D-0018); Far North Services LLC, Anchorage, Alaska (FA5000-22-D-0019); and Kuchar Construction LLC, Eagle River, Alaska (FA5000-22-D-0020), have been awarded a $30,000,000 indefinite-delivery/indefinite-quantity contract for exterior paint on Joint Base Elmendorf-Richardson, Anchorage, Alaska. Work is expected to be completed by May 31, 2027. Fiscal 2022 operations and management funds in the amount of $2,000 are being obligated at the time of award. The 673rd Contracting Squadron, Joint Base Elmendorf-Richardson, Anchorage, Alaska, is the contracting activity.",
  },
  {
    date: "2015-12-07",
    verb: "have each been awarded, a dollar amount beside each firm",
    legacy: "unparsed",
    firms: ["WGL Energy Services Inc.", "Talen Energy Marketing LLC"],
    amount: null,
    text: "WGL Energy Services Inc., Herndon, Virginia (SPE600-16-D-8005), $19,288,940; and Talen Energy Marketing LLC, Allentown, Pennsylvania (SPE600-16-D-8001), $9,911,634, have each been awarded a firm-fixed-price contract under solicitation SPE600-15-R-0418 for electricity and ancillary services. These contracts were competitive acquisitions with six offers received. They are one-year contracts with no option periods. Locations of performance are Virginia, Pennsylvania, Maryland, and Washington, District of Columbia, with a Dec. 31, 2016, performance completion date. Using military service is Navy. Type of appropriation is fiscal 2016 through fiscal 2017 Navy working capital funds. The contracting activity is the Defense Logistics Agency Energy, Fort Belvoir, Virginia.",
  },
];
