"""Thin CRM client over the shared Mongo (hotrod-mongo :27017, database `crm`).

Collections: companies, contacts, deals, activities  (schema/indexes in init_crm.js).
Everything upserts idempotently on a natural key so re-ingesting a lead is safe — this is
the store the outreach pipeline (proposals / 48-dealer batches) writes into.

    from crm import CRM
    db = CRM()
    cid = db.upsert_company({"name": "V Rides Garage", "domain": "vridesgarage.com",
                             "industry": "Auto dealer", "source": "gio", "tags": ["restomod"]})
    pid = db.upsert_contact({"name": "Mike G", "email": "mike@vridesgarage.com",
                             "company_id": cid, "role": "GM"})
    did = db.upsert_deal({"title": "Demand-sensor dashboard", "company_id": cid,
                          "stage": "proposal", "value": 25000, "currency": "USD"})
    db.log_activity("deal", did, "note", body="Discovery call done; proposal sent.")
"""
from __future__ import annotations

import os
from datetime import datetime, timezone

from pymongo import MongoClient
from bson import ObjectId

MONGO_URI = os.environ.get("CRM_MONGO_URI", "mongodb://127.0.0.1:27017")
DB_NAME = os.environ.get("CRM_DB", "crm")


def _now():
    return datetime.now(timezone.utc)


class CRM:
    def __init__(self, uri: str = MONGO_URI, db: str = DB_NAME):
        self.db = MongoClient(uri)[db]

    # ---- companies ----------------------------------------------------------
    def upsert_company(self, doc: dict) -> ObjectId:
        """Upsert on domain (fallback: exact name). Returns _id."""
        doc = {**doc}
        doc.setdefault("tags", [])
        key = {"domain": doc["domain"]} if doc.get("domain") else {"name": doc["name"]}
        return self._upsert("companies", key, doc)

    # ---- contacts -----------------------------------------------------------
    def upsert_contact(self, doc: dict) -> ObjectId:
        """Upsert on email (fallback: name + company_id). Returns _id."""
        doc = {**doc}
        doc.setdefault("tags", [])
        if doc.get("email"):
            key = {"email": doc["email"]}
        else:
            key = {"name": doc["name"], "company_id": doc.get("company_id")}
        return self._upsert("contacts", key, doc)

    # ---- deals --------------------------------------------------------------
    def upsert_deal(self, doc: dict) -> ObjectId:
        """Upsert on (title + company_id). Returns _id."""
        doc = {**doc}
        doc.setdefault("tags", [])
        doc.setdefault("stage", "lead")
        key = {"title": doc["title"], "company_id": doc.get("company_id")}
        return self._upsert("deals", key, doc)

    def move_stage(self, deal_id, stage: str):
        upd = {"stage": stage, "updated_at": _now()}
        if stage in ("won", "lost"):
            upd["closed_at"] = _now()
        self.db.deals.update_one({"_id": deal_id}, {"$set": upd})
        self.log_activity("deal", deal_id, "note", body=f"Stage → {stage}")

    # ---- activities (append-only timeline) ----------------------------------
    def log_activity(self, subject_type: str, subject_id, type: str,
                     body: str | None = None, subject: str | None = None,
                     occurred_at: datetime | None = None, **extra) -> ObjectId:
        doc = {"subject_type": subject_type, "subject_id": subject_id, "type": type,
               "subject": subject, "body": body, "occurred_at": occurred_at or _now(),
               "created_at": _now(), **extra}
        return self.db.activities.insert_one(doc).inserted_id

    def timeline(self, subject_type: str, subject_id):
        return list(self.db.activities.find(
            {"subject_type": subject_type, "subject_id": subject_id}).sort("occurred_at", -1))

    # ---- helpers ------------------------------------------------------------
    def pipeline(self, owner: str | None = None) -> dict:
        """Deal count + total value grouped by stage (optionally per owner)."""
        match = {"owner": owner} if owner else {}
        agg = self.db.deals.aggregate([
            {"$match": match},
            {"$group": {"_id": "$stage", "n": {"$sum": 1},
                        "value": {"$sum": {"$ifNull": ["$value", 0]}}}},
        ])
        return {r["_id"]: {"n": r["n"], "value": r["value"]} for r in agg}

    def _upsert(self, coll: str, key: dict, doc: dict) -> ObjectId:
        now = _now()
        doc = {**doc, "updated_at": now}
        res = self.db[coll].update_one(
            key, {"$set": doc, "$setOnInsert": {"created_at": now}}, upsert=True)
        if res.upserted_id:
            return res.upserted_id
        return self.db[coll].find_one(key, {"_id": 1})["_id"]


if __name__ == "__main__":
    import sys
    db = CRM()
    for c in ("companies", "contacts", "deals", "activities"):
        print(f"{c:12} {db.db[c].estimated_document_count():>6} docs")
    print("\npipeline:", db.pipeline())
