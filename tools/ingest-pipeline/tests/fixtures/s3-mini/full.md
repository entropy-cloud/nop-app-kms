<a id="pdf-page-1"></a>

HEADING

# Acme Resolve Online (AROL) Reference Manual

Effective: 18 October 2024

Release 24.2

© 2005-2024 Acme. All Rights Reserved.

Acme Confidential

<a id="pdf-page-2"></a>

© 2021–2024 Acme. All Rights Reserved.

## Notice on Confidentiality, Intellectual Property Rights and Disclaimers (“Notice”)

**Confidentiality.** This document and any information, data, representations, materials, recommendations, exhibits, appendices or glossaries contained herein or attached hereto (collectively, the “<u>Material</u>”) is proprietary and confidential to Acme. The Material is furnished to you solely in your capacity as a client and/or potential client of Acme and/or a participant in the Acme payments system. You agree to keep the Material confidential and not to use or disclose the Material for any purpose other than in such capacity. By accepting the Material, you agree that the Material is intended for use by you solely subject to the confidentiality restrictions in (i) the Acme Charter Documents (as applicable), (ii) the Acme Core Rules and Acme Product and Service Rules, the Acme Payment System Operating Regulations – Russia, Acme International Travelers Cheque Operating Regulations, V PAY Core Rules and V PAY Product and Service Rules and Acme Supplemental Requirements (collectively, the “<u>Acme Rules</u>”) (as applicable), (iii) for AcmeNet Processors, an executed and valid AcmeNet Letter of Agreement on file with Acme, and (iv) for other third parties, a current participation agreement that includes applicable confidentiality provisions, other non-disclosure agreement with Acme that covers disclosure and use of the Material, and/or other confidentiality agreements that limit your use and disclosure of the Material. The Material may only be disseminated within your organization on a need-to-know basis to enable your participation in the product, service and/or program described herein and/or in the Acme payments system.

Please be advised that the Material may constitute material non-public information under U.S. federal securities laws and that purchasing or selling securities of Acme Inc. while being aware of material non-public information would constitute a violation of applicable U.S. federal securities laws.

**Intellectual Property Rights.** The Material is protected by copyright. The Material and/or any part of the Material must not be duplicated, reproduced, published, distributed or disclosed, in whole or in part, in any form by any means without Acme’s prior written authorization, including to any third party. Acme owns the trademarks, logos, trade names and service marks, whether registered or unregistered, contained in the Material. Third-party trademarks not attributed to Acme are the property of their respective owners, are used for identification purposes only, and do not necessarily imply product endorsement or affiliation with Acme.

**Disclaimers.** THE MATERIAL HEREIN IS PROVIDED ON AN “AS IS,” “WHERE IS,” BASIS, “WITH ALL FAULTS” KNOWN AND UNKNOWN. THE MATERIAL HEREIN IS INTENDED FOR INFORMATIONAL PURPOSES ONLY AND SHOULD NOT BE RELIED UPON FOR OPERATIONAL, MARKETING, LEGAL, REGULATORY, TECHNICAL, TAX, FINANCIAL OR OTHER ADVICE. TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, ACME EXPLICITLY DISCLAIMS ALL WARRANTIES, EXPRESS OR IMPLIED, REGARDING THE MATERIAL HEREIN, INCLUDING ANY IMPLIED WARRANTY OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT (INCLUDING, BUT NOT LIMITED TO, NON-INFRINGEMENT OF THIRD-PARTY INTELLECTUAL PROPERTY RIGHTS). ACME DOES NOT MAKE ANY WARRANTIES, REPRESENTATIONS, GUARANTEES OR INDEMNITIES AS TO THE COMPLETENESS, ACCURACY AUTHENTICITY, USEFULNESS, TIMELINESS, RELIABILITY OR APPROPRIATENESS OF THE MATERIAL HEREIN OR OF THE INFORMATION OR MATERIALS REFERENCED HEREIN. ACME IS NOT LIABLE OR RESPONSIBLE FOR YOUR USE OR DISCLOSURE OF OR RELIANCE ON THE MATERIAL HEREIN, INCLUDING ERRORS OF ANY KIND, CONTAINED IN THE MATERIAL. NOTHING IN THIS NOTICE OR THE MATERIAL HEREIN SHALL BE DEEMED TO EXCLUDE OR LIMIT LIABILITY THAT CANNOT BE EXCLUDED OR LIMITED AS A MATTER OF LAW.

USE OF THE MATERIAL HEREIN IS AT YOUR OWN RISK. THE MATERIAL HEREIN SHOULD BE INDEPENDENTLY EVALUATED IN LIGHT OF YOUR SPECIFIC BUSINESS NEEDS AND ANY APPLICABLE LAWS AND REGULATIONS. THE

<a id="pdf-page-3"></a>

MATERIAL HEREIN IS NOT INTENDED AS INVESTMENT OR LEGAL ADVICE, AND READERS AND RECIPIENTS OF THE MATERIAL ARE ENCOURAGED TO SEEK THE ADVICE OF A COMPETENT PROFESSIONAL WHERE SUCH ADVICE IS REQUIRED.

THE MATERIAL HEREIN MAY CONTAIN DEPICTIONS AND DESCRIPTIONS OF A PRODUCT, SERVICE AND/OR PROGRAM CURRENTLY IN THE PROCESS OF DEVELOPMENT AND DEPLOYMENT, AND SHOULD BE UNDERSTOOD AS A REPRESENTATION OF THE POTENTIAL FEATURES OF THE FULLY-DEPLOYED PRODUCT, SERVICE AND/OR PROGRAM. ANY FINAL VERSION OF SUCH PRODUCT, SERVICE AND/OR PROGRAM MAY NOT CONTAIN ALL OF THE FEATURES DESCRIBED IN THE MATERIAL. WHERE POTENTIAL FUTURE FUNCTIONALITY IS HIGHLIGHTED, ACME DOES NOT PROVIDE ANY WARRANTY ON WHETHER SUCH FUNCTIONALITY WILL BE AVAILABLE OR IF IT WILL BE DELIVERED IN ANY PARTICULAR MANNER OR MARKET. PARTICIPATION IN PRODUCTS, SERVICES AND/OR PROGRAMS, IF AND WHEN OFFERED, MAY BE SUBJECT TO ACME’S TERMS AND CONDITIONS.

THE MATERIAL HEREIN COULD INCLUDE TECHNICAL INACCURACIES OR TYPOGRAPHICAL ERRORS. CHANGES MAY BE PERIODICALLY MADE TO THE MATERIAL. SUCH CHANGES WILL BE INCORPORATED IN NEW EDITIONS OF THE MATERIAL. ACME MAY MAKE IMPROVEMENTS AND/OR CHANGES IN OR TO THE PRODUCT(S), SERVICE(S) AND/OR PROGRAM(S) DESCRIBED IN THE MATERIAL HEREIN AT ANY TIME AT ACME’S SOLE DISCRETION. ACME MAY MODIFY, REPLACE OR RECALL THE MATERIAL HEREIN AT ANY TIME WITHOUT NOTICE TO ANY PARTY AND AT ACME’S SOLE DISCRETION.

Additional disclaimers and/or notifications may be found in the “Additional Notices” section of this document and/or in the Material herein.

**Relationship to the Acme Rules.** The Material is not part of the Acme Rules. In the event of any conflict between the Material, any document referenced herein or any communications concerning the Material, and any content in the Acme Rules, the Acme Rules shall govern and control.

**Definitions.** Capitalized terms not otherwise defined herein have the meanings given to them in the Acme Core Rules and Acme Product and Service Rules.

As used in this Notice, the terms "you" or "your” refer to (i) the person using the Material in any way, (ii) your organization and/or (ii) your or your organization’s Sponsor.

“Acme” refers to the relevant Acme entity that has entered into an agreement with you governing the subject matter of the Material, being only one of the following Acme entities, and any of its current and former affiliates, employees, successors or assigns:

l Acme Canada Corporation;

l Acme do Brasil Empreendimentos Ltda.;

l Acme Europe Limited;

Acme International Service Association;

l Acme International Servicios de Pagos Espana, S.R.L.U.;

Acme U.S.A. Inc;

<a id="pdf-page-4"></a>

l Acme Worldwide Pte Limited; OR

l Another Acme entity that is an affiliate of any of the foregoing entities.

## \* \* \*

If you have questions about a Acme product, service, program or capability, please contact your Acme representative.

<a id="pdf-page-5"></a>

## Contents

## Document Revisions

- **Chapter 1 • AROL Reports Overview**
- AROL Report Permissions. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 13
- AROL Report Dashboard. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 13
- AROL Scheduled Reporting. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 14
- AROL Documentation. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 15
- AROL Contacts. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 16
- AROL Terminology Changes. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 17
- BIN Terminology Changes in AROL. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 17
- Exception File Terminology Changes in AROL. . . . . . . . . . . . . . . . . . . . . . 17
- **Chapter 2 • AROL Reports**
- AROL Usage Reports – 100 Series. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 19
- AROL Trends in Usage Reports – 200 Series. . . . . . . . . . . . . . . . . . . . . . . . . . 21
- AROL Aging Reports – 300 Series. . . . . . . . . . . . . . . . . . . . . . 21
- AROL Case Filing Reports – 400 Series. . . . . . . . . . . . . . . . . . . . . . 22
- AROL Financial Reports – 500 Series. . . . . . . . . . . . . . . . . . . . 22
- AROL Administration Reports – 900 Series. . . . . . . . . . . . . . . . . . . 22
- Generate a Report in AROL. . . . . . . . . . . . . . . . . . . . 24
- **Chapter 3 • AROL 100 Series Report Samples**
- 100 – ROL Usage Report. . . . . . . . . . . . . . . . . . . . . . . . . 28
- 100 – ROL Usage Report Usage. . . . . . . . . . . . . . . . . . . 29
- 100 – ROL Usage Report Scheduled Reporting Parameters. . . . . . . . . . . . 29
- 100 – ROL Usage Report Layout. . . . . . . . . . . . . . . . . 29
- 101 – User Effectiveness Report. . . . . . . . . . . . . . . . . . 34
- 101 – User Effectiveness Report Usage. . . . . . . . . . . . . . . 34

17 May 2024

Acme Confidential

5

<a id="pdf-page-6"></a>

Acme Resolve Online (AROL) – Reference Manual

- 101 – User Effectiveness Report Layout. 34
- 105 – Transaction Inquiry Detail Report. 36
- 105 – Transaction Inquiry Detail Report Usage. 36
- 105 – Transaction Inquiry Detail Report Scheduled Reporting Parameters. 36
- 105 – Transaction Inquiry Detail Report Layout. 37
- 115 – Questionnaire Usage Report. 38
- 115 – Questionnaire Usage Report Usage. 38
- 115 – Questionnaire Usage Report Layout. 39
- 120 – Pre-Arbitration Resolution Report. 41
- 120 – Pre-Arbitration Resolution Report Usage. 41
- 120 – Pre-Arbitration Resolution Report Layout. 42
- 125 – Pre-Compliance Resolution Report. 44
- 125 – Pre-Compliance Resolution Report Usage. 44
- 125 – Pre-Compliance Resolution Report Layout. 44
- 130 – Daily Activity Report. 46
- 130 – Daily Activity Report Usage. 47
- 130 – Daily Activity Report Scheduled Reporting Parameters. 47
- 130 – Daily Activity Report Layout. 48
- 135 – Summary of Outgoing Attached Images Report. 62
- 135 – Summary of Outgoing Attached Images Report Usage. 62
- 135 – Summary of Outgoing Attached Images Report Layout. 63
- 140 – Bulk Upload Exceptions Report. 65
- 140 – Bulk Upload Exceptions Report Usage. 65
- 140 – Bulk Upload Exceptions Report Layout. 66
- 150 – Accounting Entry Memo Report. 67
- 150 – Accounting Entry Memo Report Usage. 67
- 150 – Accounting Entry Memo Report Scheduled Reporting Parameters. 68
- 150 – Accounting Entry Memo Report Layout. 68
- 160 – Fraud Activity Report. 70

17 May 2024

Acme Confidential

6

<a id="pdf-page-7"></a>

Acme Resolve Online (AROL) – Reference Manual

- 160 – Fraud Activity Report Usage. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 70
- 160 – Fraud Activity Report Scheduled Reporting Parameters. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 70
- 160 – Fraud Activity Report Layout. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 71
- 161 – VFMP Report. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 75
- 161 – VFMP Report Usage. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 75
- 161 – VFMP Report Scheduled Reporting Parameters. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 75
- 161 – VFMP Report Layout. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 76
- 165 – RFC/VCRFS Information Report. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 80
- 165 – RFC/VCRFS Information Report Usage. . . . . . . . . . . . . . . . . . . . . . . . . . . . 80
- 165 – RFC/VCRFS Information Report Scheduled Reporting Parameters. . . . . . . . . . . . 80
- 165 – RFC/VCRFS Information Report Layout. . . . . . . . . . . . . . . . . . . . . . 81
- 176 – Collaboration Analysis Report. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 83
- 176 – Collaboration Analysis Report Usage. . . . . . . . . . . . . . . . . . . . . . 83
- 176 – Collaboration Analysis Report Layout. . . . . . . . . . . . . . . . . . 84
- 180 – Exception File Update Activity Report. . . . . . . . . . . . . . . . . . 86
- 180 – Exception File Update Activity Report Usage. . . . . . . . . . . . . . . . . 87
- 180 – Exception File Update Activity Report Scheduled Reporting Parameters. . 87
- 180 – Exception File Update Activity Report Layout. . . . . . . . . . . . . . 88
- ter 4 • AROL Report Samples – 200, 300, 400, 500, and 900 Series
- 200 – Monthly Activity Summary Report. . . . . . . . . . . . . . . . . . . . . . . . . . . 90
- 200 – Monthly Activity Summary Report Usage. . . . . . . . . . . . . . . . . 91
- 200 – Monthly Activity Summary Report Scheduled Reporting Parameters. . . . 91
- 200 – Monthly Activity Summary Report Layout. . . . . . . . . . . . . . 93
- 210 – Activity Usage Report. . . . . . . . . . . . . . . . . . . . 98
- 210 – Activity Usage Report Usage. . . . . . . . . . . . . . . 98
- 210 – Activity Usage Report Scheduled Reporting Parameters. . . . . . . 99
- 210 – Activity Usage Report Layout. . . . . . . . . . . . . 100
- 301 – Dispute Cycle Aging Report. . . . . . . . . . . . . . . 106
- 301 – Dispute Cycle Aging Report Usage. . . . . . . . . . . . 106

17 May 2024

Acme Confidential

7

<a id="pdf-page-8"></a>

Acme Resolve Online (AROL) – Reference Manual

- 301 – Dispute Cycle Aging Report Layout. . . . . . . . . . . . . . . . . . . . . . . 107
- 305 – Pre-Arbitration Aging Report. . . . . . . . . . . . . . . . . . . . . . . . . 108
- 305 – Pre-Arbitration Aging Report Usage. . . . . . . . . . . . . . . . . . . 108
- 305 – Pre-Arbitration Aging Report Scheduled Reporting Parameters. . . . . . . . . 109
- 305 – Pre-Arbitration Aging Report Layout. . . . . . . . . . . . . . . . . . . 110
- 310 – Pre-Compliance Aging Report. . . . . . . . . . . . . . . . . . . . . 111
- 310 – Pre-Compliance Aging Report Usage. . . . . . . . . . . . . . . . . . 112
- 310 – Pre-Compliance Aging Report Layout. . . . . . . . . . . . . . . . . 112
- 400 – Case Filing Resolution Report. . . . . . . . . . . . . . . . . . . . . 113
- 400 – Case Filing Resolution Report Usage. . . . . . . . . . . . . . . . . 114
- 400 – Case Filing Resolution Report Layout. . . . . . . . . . . . . . . . 114
- 410 – Case Filing Performance Report. . . . . . . . . . . . . . . . . 116
- 410 – Case Filing Performance Report Usage. . . . . . . . . . . . . . . 116
- 410 – Case Filing Performance Report Layout. . . . . . . . . . . . . . . 116
- 500 – Financial Reconciliation Report. . . . . . . . . . . . . . . . . . 118
- 500 – Financial Reconciliation Report Usage. . . . . . . . . . . . . 118
- 500 – Financial Reconciliation Report Scheduled Reporting Parameters. . . . . 119
- 500 – Financial Reconciliation Report Layout. . . . . . . . . . . . . . 120
- 505 – Rejects and Returns Report. . . . . . . . . . . . . . . . . 124
- 505 – Rejects and Returns Report Usage. . . . . . . . . . . . . 124
- 505 – Rejects and Returns Report Scheduled Reporting Parameters. . . . . 124
- 505 – Rejects and Returns Report Layout. . . . . . . . . . . . . 125
- 900 – User Configuration Audit Report. . . . . . . . . . . . . . . . 127
- 900 – User Configuration Audit Report Usage. . . . . . . . . . . . . 127
- 900 – User Configuration Audit Report Layout. . . . . . . . . . . . 127
- 901 – Edit Management Report. . . . . . . . . . . . . . . . 128
- 901 – Edit Management Report Usage. . . . . . . . . . . . 128
- 901 – Edit Management Report Layout. . . . . . . . . . . . 128
- 905 – Role Assignment Report. . . . . . . . . . . . . 129

17 May 2024

Acme Confidential

8

<a id="pdf-page-9"></a>

Acme Resolve Online (AROL) – Reference Manual

- 905 – Role Assignment Report Usage. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 129
- 905 – Role Assignment Report Layout. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 129
- 910 – Member Configuration Audit Report. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 130
- 910 – Member Configuration Audit Report Usage. . . . . . . . . . . . . . . . . . . . . . . . . . . . . 130
- 910 – Member Configuration Audit Report Layout. . . . . . . . . . . . . . . . . . . . . . . . . . . . . 131
- 915 – Member Ownership Report. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 132
- 915 – Member Ownership Report Usage. . . . . . . . . . . . . . . . . . . . . . . . . . . . 132
- 915 – Member Ownership Report Layout. . . . . . . . . . . . . . . . . . . . . . . . . 133
- 920 – Member Access Audit Report. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 134
- 920 – Member Access Audit Report Usage. . . . . . . . . . . . . . . . . . . . . . . 134
- 920 – Member Access Audit Report Layout. . . . . . . . . . . . . . . . . . . . 135
- 925 – Subscription Services Report. . . . . . . . . . . . . . . . . . . . . . . . 135
- 925 – Subscription Services Report Usage. . . . . . . . . . . . . . . . . . . 135
- 925 – Subscription Services Report Layout. . . . . . . . . . . . . . . . . 136
- 930 – DM5 Exception Report. . . . . . . . . . . . . . . . . . . . . . 136
- 930 – DM5 Exception Report Usage. . . . . . . . . . . . . . . . . . 136
- 930 – DM5 Exception Report Layout. . . . . . . . . . . . . . . . 137
- **Chapter 5 • AROL Troubleshooting**
- Problems Accessing AROL From VOL Page. . . . . . . . . . . . . . . . . . . . . 138
- Resolve Browser Pop-Up Function to Access AROL from VOL. . . . . . . . . . . . 139
- Full Temporary Internet Files Cache Results in Logging and Reporting Problems. . . . 139
- Clear Browser Temporary Cache. . . . . . . . . . . . . . . . 140
- **Chapter 6 • AROL Error Messages**
- **Appendix A • AROL Dispute Edits**
- AROL General Edit Error Codes. . . . . . . . . . . . . . . . . . . . . . 195
- AROL Fraud Edit Error Codes. . . . . . . . . . . . . . . . 196
- AROL Authorization Edit Error Codes. . . . . . . . . . . . . . 197

17 May 2024

Acme Confidential

9

<a id="pdf-page-10"></a>

Acme Resolve Online (AROL) – Reference Manual

- AROL Processing Error Edit Error Codes. 200
- AROL Consumer Edit Error Codes. 201
- AROL Timeline Edit Error Codes. 202
- AROL Pre-Compliance Edit Error Codes. 203

17 May 2024

Acme Confidential

10

<a id="pdf-page-11"></a>

# Document Revisions

This version of the document includes the following updates.

| Section | Change Description |
| --- | --- |
| AROL Contacts | Updated contact links for the LAC region. |
| l 160 - Fraud Activity Report Scheduled | Added information on a new parameter option to only display |
| Reporting Parameters | fraud reports on declined transactions. |
| l 200 - Monthly Activity Summary | Updated information regarding fraud reports on declined |
| Report Layout | transactions. |
| l 210 - Activity Usage Report Layout |  |
| Tables throughout the document. | Enhanced structure of tables throughout this document for accessibility. |
| AROL Error Messages | l Updated ROL-2117. l Added ROL-3608, ROL-3610, and ROL-3611. |

17 May 2024

Acme Confidential

11

<a id="pdf-page-12"></a>

## Chapter 1 AROL Reports Overview

Acme Resolve Online (AROL)-generated reports can be generated and exported.

AROL reports provide a variety of data that support users who:

l Handle customer transaction inquiries and all related back-office tasks.

l Supervise others who perform customer transaction inquiries and back-office tasks and who have responsibility for back-office workflow and reporting functions.

l Need detailed information about the CSV file for the exporting of report files.

AROL reports are organized as:

l 100 Series – Usage Reports

200 Series – Trends in Usage Reports

300 Series – Aging Reports

l 400 Series – Case Filing Reports

l 500 Series – Financial Reports

900 Series – Administration Reports

**Important:** As outlined in Exception File Terminology Changes in AROL, the term "Exception File" was rebranded as "Account Screen Authorization File" in the October 2023 (23.2) release.

17 May 2024

Acme Confidential

12

<a id="pdf-page-13"></a>

Acme Resolve Online (AROL) – Reference Manual AROL Reports Overview

However, the name of "Report 180 – Exception File Update Activity Report", along with all instances of "Exception File" in the report CSV output, remain unchanged.

## AROL Report Permissions

Most Acme Resolve Online (AROL) user roles have permissions to generate, view and export the basic client reports. Other client reports are accessible to a limited number of user roles. Member Site Administrators, Supervisors, Reporting/Batch Processing Analysts, and Universal Users have permissions to generate, view and export all client reports.

## For Clients

Basic reports most user roles can access include:

130 – Daily Activity Report

l 135 – Summary of Outgoing Attached Images Report

140 – Bulk Upload Exceptions Report

l 150 – Accounting Entry Memo Report

160 – Fraud Activity Report

165 – RFC/VCRFS Information Summary Report

180 – Exception File Update Activity Report

200 – Monthly Activity Summary Report

210 – Activity Usage Report

l 500 – Financial Reconciliation Report

l 505 – Rejects and Returns Report

For further information, see Acme Resolve Online Administrator Guide, Appendix A.

## AROL Report Dashboard

The Report Dashboard is a Acme Resolve Online (AROL) feature that provides clients the flexibility to schedule and access the completed report from a centralized repository based on their needs. This functionality enables users to retrieve close to real-time reports, irrespective of their time zone. Users can also schedule reports for different time zones. The completed reports can be accessed in AROL and downloaded to the local systems.

See Acme Resolve Online User Guide, Report Dashboard, for details on how to schedule and access the generated reports.

17 May 2024

Acme Confidential

13
