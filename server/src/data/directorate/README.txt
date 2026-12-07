CivicReflex Municipal Directorate Registry — source extraction
===============================================================

Files:
- gba_head_office_officers.csv: 33 rows transcribed from the GBA head-office officers contact list.
- five_city_corporations_officers.csv: corporation-wide and zone-level officer rows transcribed from the city corporation contact list.

Primary sources:
1. Greater Bengaluru Authority Officers Contact Details, as on 08-12-2025
   https://updates.bbmpgov.in/v1/api/file/417944643347-HODs%20Contact%20list_08-12-2025.pdf
2. Bengaluru City Corporations Contact Details, as on 08-12-2025
   https://updates.bbmpgov.in/v1/api/file/835746023571-City%20Corp%20Contact%20Details.pdf

Important handling rules:
- These are snapshots dated 08-12-2025, not live directories.
- Names, designations, contact numbers and email strings are retained as published where transcribed.
- Blank email fields mean the source table did not provide an email for that row; they do not mean the officer has no email.
- Some source entries contain apparent formatting or typographical irregularities. Do not silently normalize or "correct" them. Verify against a newer official source before publishing.
- Do not infer department reporting lines or assign officers to departments beyond what the designation explicitly says.
- Do not treat these lists as a complete establishment/staff roster.
- Do not merge these government-published contacts with CivicReflex-registered personnel.
- Phone numbers are stored as text to preserve leading digits and formatting.
- Recommended UI status: "Source snapshot: 08 Dec 2025 — current appointment not reverified".

Suggested import fields:
- source_title, source_url, source_as_of_date, verification_status
- officer_name_as_published, role/designation_as_published, corporation_as_published, zone_as_published
- phone_as_published, email_as_published

This is a structured transcription for development and review, not an official live API.
