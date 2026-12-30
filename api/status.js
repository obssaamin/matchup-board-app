import { db, send } from './_db.js';

// GET /api/status  ->  when the data was last synced
export default async function handler(req, res) {
  try {
    const pool = db();
    const run = (await pool.query(
      'select finished_at, summary from sync_runs where ok order by id desc limit 1')).rows[0];
    send(res, 200, { lastSync: run ? run.finished_at : null, summary: run ? run.summary : null }, 's-maxage=60, stale-while-revalidate=600');
  } catch (e) {
    console.error(e);
    send(res, 500, { error: e.message });
  }
}
