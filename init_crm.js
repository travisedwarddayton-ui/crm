// Idempotent init for the `crm` database on the shared Mongo (hotrod-mongo :27017).
// Re-runnable: creates collections + JSON-schema validators (collMod if they already exist)
// and ensures indexes. Never drops data.
//
//   mongosh mongodb://127.0.0.1:27017 init_crm.js
//   (or)  docker exec -i hotrod-mongo mongosh --quiet < init_crm.js

const db = db.getSiblingDB("crm");

// ---- collection specs: name -> { validator, indexes } -----------------------
const STAGES = ["lead", "contacted", "qualified", "proposal", "negotiation", "won", "lost"];
const ACT_TYPES = ["note", "call", "email", "meeting", "task", "linkedin"];
const SUBJECTS = ["company", "contact", "deal"];

const specs = {
  companies: {
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["name", "created_at"],
        properties: {
          name:      { bsonType: "string" },
          domain:    { bsonType: ["string", "null"] },
          industry:  { bsonType: ["string", "null"] },
          location:  { bsonType: ["string", "null"] },
          website:   { bsonType: ["string", "null"] },
          phone:     { bsonType: ["string", "null"] },
          source:    { bsonType: ["string", "null"] },   // where the lead came from
          tags:      { bsonType: "array", items: { bsonType: "string" } },
          owner:     { bsonType: ["string", "null"] },   // account owner (user key)
          notes:     { bsonType: ["string", "null"] },
          created_at:{ bsonType: "date" },
          updated_at:{ bsonType: ["date", "null"] },
        },
      },
    },
    indexes: [
      { key: { domain: 1 }, opts: { unique: true, sparse: true, name: "uniq_domain" } },
      { key: { name: 1 },   opts: { name: "by_name" } },
      { key: { tags: 1 },   opts: { name: "by_tag" } },
      { key: { owner: 1 },  opts: { name: "by_owner" } },
    ],
  },

  contacts: {
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["name", "created_at"],
        properties: {
          company_id:{ bsonType: ["objectId", "null"] },
          name:      { bsonType: "string" },
          email:     { bsonType: ["string", "null"] },
          phone:     { bsonType: ["string", "null"] },
          role:      { bsonType: ["string", "null"] },   // title / job role
          linkedin:  { bsonType: ["string", "null"] },
          source:    { bsonType: ["string", "null"] },
          tags:      { bsonType: "array", items: { bsonType: "string" } },
          owner:     { bsonType: ["string", "null"] },
          notes:     { bsonType: ["string", "null"] },
          created_at:{ bsonType: "date" },
          updated_at:{ bsonType: ["date", "null"] },
        },
      },
    },
    indexes: [
      { key: { email: 1 },      opts: { unique: true, sparse: true, name: "uniq_email" } },
      { key: { company_id: 1 }, opts: { name: "by_company" } },
      { key: { name: 1 },       opts: { name: "by_name" } },
      { key: { tags: 1 },       opts: { name: "by_tag" } },
    ],
  },

  deals: {
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["title", "stage", "created_at"],
        properties: {
          title:      { bsonType: "string" },
          company_id: { bsonType: ["objectId", "null"] },
          contact_id: { bsonType: ["objectId", "null"] },
          stage:      { enum: STAGES },
          value:      { bsonType: ["double", "int", "long", "null"] },
          currency:   { bsonType: ["string", "null"] },  // ISO 4217, e.g. USD/EUR
          owner:      { bsonType: ["string", "null"] },
          probability:{ bsonType: ["int", "double", "null"] }, // 0-100
          expected_close: { bsonType: ["date", "null"] },
          closed_at:  { bsonType: ["date", "null"] },
          source:     { bsonType: ["string", "null"] },
          tags:       { bsonType: "array", items: { bsonType: "string" } },
          notes:      { bsonType: ["string", "null"] },
          created_at: { bsonType: "date" },
          updated_at: { bsonType: ["date", "null"] },
        },
      },
    },
    indexes: [
      { key: { stage: 1 },      opts: { name: "by_stage" } },
      { key: { company_id: 1 }, opts: { name: "by_company" } },
      { key: { owner: 1 },      opts: { name: "by_owner" } },
      { key: { expected_close: 1 }, opts: { name: "by_close" } },
    ],
  },

  activities: {
    validator: {
      $jsonSchema: {
        bsonType: "object",
        required: ["subject_type", "subject_id", "type", "occurred_at"],
        properties: {
          subject_type: { enum: SUBJECTS },       // what this activity is attached to
          subject_id:   { bsonType: "objectId" },
          type:         { enum: ACT_TYPES },
          subject:      { bsonType: ["string", "null"] }, // short summary line
          body:         { bsonType: ["string", "null"] },
          direction:    { bsonType: ["string", "null"] }, // inbound/outbound
          done:         { bsonType: ["bool", "null"] },   // for tasks
          due_at:       { bsonType: ["date", "null"] },
          created_by:   { bsonType: ["string", "null"] },
          occurred_at:  { bsonType: "date" },
          created_at:   { bsonType: ["date", "null"] },
        },
      },
    },
    indexes: [
      { key: { subject_type: 1, subject_id: 1, occurred_at: -1 }, opts: { name: "by_subject" } },
      { key: { type: 1 },     opts: { name: "by_type" } },
      { key: { due_at: 1 },   opts: { sparse: true, name: "by_due" } },
    ],
  },
};

// ---- apply idempotently ------------------------------------------------------
const existing = new Set(db.getCollectionNames());
for (const [name, spec] of Object.entries(specs)) {
  if (existing.has(name)) {
    db.runCommand({ collMod: name, validator: spec.validator, validationLevel: "moderate" });
    print(`collMod  ${name} (validator refreshed)`);
  } else {
    db.createCollection(name, { validator: spec.validator, validationLevel: "moderate" });
    print(`created  ${name}`);
  }
  for (const ix of spec.indexes) {
    db.getCollection(name).createIndex(ix.key, ix.opts);
  }
  print(`indexes  ${name}: ${spec.indexes.map(i => i.opts.name).join(", ")}`);
}

print("\ncrm database ready:");
db.getCollectionNames().forEach(c => print("  " + c + "  (" + db.getCollection(c).countDocuments() + " docs)"));
