// npm run mongo:setup
// Creates the 3 MongoDB collections with their $jsonSchema validators and indexes
// (db/mongo_schema.js). Safe to re-run: an existing collection only gets its
// validator updated (collMod) and missing indexes created. Data is not touched.
const { connectMongo, closeMongo } = require('../src/mongo');
const { VALIDATORS, INDEXES } = require('../db/mongo_schema');

async function main() {
  const db = await connectMongo();
  const existing = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);

  for (const [name, validator] of Object.entries(VALIDATORS)) {
    const options = { validator, validationLevel: 'strict', validationAction: 'error' }; // reject bad documents
    if (existing.includes(name)) {
      await db.command({ collMod: name, ...options });
      console.log(`${name}: validator updated`);
    } else {
      await db.createCollection(name, options);
      console.log(`${name}: collection created with validator`);
    }
    const indexes = INDEXES[name] || [];
    if (indexes.length) {
      await db.collection(name).createIndexes(indexes);
      console.log(`  indexes: ${indexes.map((i) => i.name).join(', ')}`);
    }
  }
}

main()
  .catch((err) => {
    console.error('mongo:setup failed:', err.message);
    process.exitCode = 1;
  })
  .finally(closeMongo);
