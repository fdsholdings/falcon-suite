import { DatabaseSync } from 'node:sqlite';
import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { SCHEMA, GOAL_TABLES, SCHEMA_VERSION } from './schema.js';

/** Reject unknown data before changing journal mode, permissions or schema. */
function inspect(db: DatabaseSync) {
	const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
	if (version === 0) {
		if (db.prepare("SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' LIMIT 1").get())
			throw new Error('Refusing to adopt a database Work did not create');
	} else {
		if (version !== 100 && version !== SCHEMA_VERSION)
			throw new Error(
				'Unsupported Work database schema version ' +
					version +
					'; keep the original store and restore the previous plugin.'
			);
		// Preparing (not executing) these projections checks the claimed format without reading rows.
		db.prepare(
			'SELECT p.id,p.outcome,p.version,c.last_seq,t.status,e.object_kind FROM project p,clerk_checkpoint c,task t,event e LIMIT 0'
		);
		db.prepare(
			'SELECT j.id,m.value,i.session_key,r.request,a.outcomes FROM job j,meta m,item_session i,receipt r,timeline_entry a LIMIT 0'
		);
		if (version === SCHEMA_VERSION)
			db.prepare(
				'SELECT g.id,g.owner,g.agent,g.audience,g.state,g.version,s.scope FROM goal g,goal_source s LIMIT 0'
			);
	}
	return version;
}

/** Open the private store or add the scoped tables to schema 100 in one transaction. */
export function openWorkDatabase(file: string): DatabaseSync {
	if (file !== ':memory:') {
		if (!isAbsolute(file)) throw new Error('Work database path must be absolute');
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
		for (const suffix of ['', '-wal', '-shm']) {
			const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
			if (stat && !stat.isFile()) throw new Error('Work database path is not a regular file');
		}
	}
	const db = new DatabaseSync(file);
	try {
		const version = inspect(db);
		if (file !== ':memory:') chmodSync(file, 0o600);
		db.exec(
			'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;'
		);
		if (version !== SCHEMA_VERSION) {
			db.exec('BEGIN IMMEDIATE');
			try {
				const current = inspect(db);
				if (current !== SCHEMA_VERSION) {
					db.exec(current === 100 ? GOAL_TABLES : SCHEMA);
					db.exec('PRAGMA user_version=' + SCHEMA_VERSION);
				}
				db.exec('COMMIT');
			} catch (error) {
				db.exec('ROLLBACK');
				throw error;
			}
		}
		if (file !== ':memory:')
			for (const suffix of ['-wal', '-shm']) {
				if (lstatSync(file + suffix, { throwIfNoEntry: false })) chmodSync(file + suffix, 0o600);
			}
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
