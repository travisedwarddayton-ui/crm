# Basic CRM (MongoDB)

Lives on the shared Mongo container **`hotrod-mongo`** (`mongo:7`, `127.0.0.1:27017`),
database **`crm`**. Same instance already hosting `cigar_master`, `hotrod`, `neptune`, etc.
This is the store the outreach pipeline (proposals, dealer batches) writes leads into.

## Collections
| collection   | one doc per            | key fields |
|--------------|------------------------|------------|
| `companies`  | account / business     | name, domain (unique), industry, source, tags, owner |
| `contacts`   | person                 | name, email (unique), company_id, role, linkedin |
| `deals`      | opportunity            | title, company_id, stage, value, currency, owner, expected_close |
| `activities` | timeline event (append-only) | subject_type+subject_id, type, body, occurred_at |

`deals.stage` ∈ lead → contacted → qualified → proposal → negotiation → won → lost.
`activities.type` ∈ note, call, email, meeting, task, linkedin.
All collections have `$jsonSchema` validators + indexes (see `init_crm.js`).

## Setup / re-run (idempotent — never drops data)
```bash
sudo docker exec -i hotrod-mongo mongosh --quiet < init_crm.js
```

## Use from Python
```bash
.venv/bin/python -m crm          # status: counts + pipeline
```
```python
from crm import CRM
db = CRM()
cid = db.upsert_company({"name": "Acme", "domain": "acme.com", "source": "gio", "tags": ["auto"]})
pid = db.upsert_contact({"name": "Jane", "email": "jane@acme.com", "company_id": cid, "role": "GM"})
did = db.upsert_deal({"title": "Dashboard", "company_id": cid, "stage": "proposal",
                      "value": 25000, "currency": "USD", "owner": "travis"})
db.log_activity("deal", did, "email", subject="Proposal sent", direction="outbound")
db.move_stage(did, "negotiation")
db.pipeline()          # {stage: {n, value}}  — funnel snapshot
db.timeline("deal", did)
```

Upserts are idempotent on a natural key (company→domain, contact→email, deal→title+company),
so re-ingesting the same lead never duplicates.
