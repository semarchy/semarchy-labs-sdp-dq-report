# Demo data: supplier exports

Two exports of a fictional supplier master, from two ERPs, to try the data quality report without
real data. Everything is invented: companies, VAT numbers, IBANs (fictitious banks) and e-mail
addresses (example.com, example.org, example.net).

| File | Rows | Separator | Source system |
|---|---|---|---|
| `ERP_FR_suppliers.csv` | 94 | `;` | ERP_FR |
| `ERP_DE_vendors.csv` | 60 | `,` | ERP_DE |

The files contain the defects a real supplier master holds (missing and malformed values,
duplicates across and within the sources, codes that are not standard, inconsistent dates...).
Finding them is the point of the exercise: walk through [the tutorial](../../docs/tutorial.md).
