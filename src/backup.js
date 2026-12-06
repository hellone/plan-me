// Sauvegarde à chaud de la base : node src/backup.js [fichier]
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

const src = process.env.DB_FILE || path.join(import.meta.dirname, '..', 'data', 'planning.db');
const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
const dest = process.argv[2] || path.join(path.dirname(src), `backup-${stamp}.db`);
const db = new DatabaseSync(src);
db.prepare('VACUUM INTO ?').run(dest);
console.log(`Sauvegarde créée : ${dest}`);
