import path from 'node:path'
import { promises as fs } from 'node:fs'
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
export function backupPath(taskId) {
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(taskId)) throw new Error('Invalid task')
  return path.join(process.cwd(),'.precompute-exports',taskId+'.sqlite')
}
export async function queueBackup(c,userId) {
  const active=(await c.execute({sql:"SELECT task_id FROM precompute_backup_tasks WHERE user_id=? AND status IN ('queued','running') AND expires_at>unixepoch() LIMIT 1",args:[userId]})).rows[0]
  if(active) return String(active[0])
  const taskId=randomUUID()
  await c.execute({sql:"INSERT INTO precompute_backup_tasks(task_id,user_id,status,expires_at) VALUES(?,?,'queued',unixepoch()+3600)",args:[taskId,userId]})
  return taskId
}
export async function runBackupTask(c,url) {
  const expired=(await c.execute('SELECT task_id FROM precompute_backup_tasks WHERE expires_at<=unixepoch()')).rows
  for(const row of expired) { await fs.unlink(backupPath(String(row[0]))).catch(()=>{});await c.execute({sql:'DELETE FROM precompute_backup_tasks WHERE task_id=?',args:[String(row[0])]}) }
  const active=(await c.execute('SELECT 1 FROM precompute_sync_barriers WHERE expires_at>unixepoch() LIMIT 1')).rows.length
  if(active) return false
  const token=randomUUID()
  const task=(await c.execute({sql:`UPDATE precompute_backup_tasks SET status='running',token=?,lease_until=unixepoch()+600
    WHERE task_id=(SELECT task_id FROM precompute_backup_tasks WHERE status='queued' OR (status='running' AND lease_until<=unixepoch()) ORDER BY rowid LIMIT 1)
    RETURNING task_id,user_id`,args:[token]})).rows[0]
  if(!task) return false
  const taskId=String(task[0]),file=backupPath(taskId)
  let source
  try {
    const role=(await c.execute({sql:'SELECT role FROM users WHERE id=?',args:[Number(task[1])]})).rows[0]?.[0]
    if(role!=='owner') throw new Error('Forbidden')
    await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700})
    const sourcePath=path.resolve(url.slice(5))
    const [stat,space]=await Promise.all([fs.stat(sourcePath),fs.statfs(path.dirname(file))])
    if(Number(space.bavail)*Number(space.bsize)<stat.size*2+100*1024*1024) throw new Error('Insufficient disk')
    source=new Database(sourcePath,{readonly:true})
    source.pragma('cache_size=-4096')
    await fs.unlink(file).catch(()=>{})
    const deadline=Date.now()+540000
    await source.backup(file,{progress:()=>{if(Date.now()>deadline) throw new Error('Backup deadline');return 100}})
    await fs.chmod(file,0o600)
    await c.execute({sql:"UPDATE precompute_backup_tasks SET status='done',lease_until=0,expires_at=unixepoch()+3600 WHERE task_id=? AND token=?",args:[taskId,token]})
    return true
  } catch {
    await fs.unlink(file).catch(()=>{})
    await c.execute({sql:"UPDATE precompute_backup_tasks SET status='failed',lease_until=0 WHERE task_id=? AND token=?",args:[taskId,token]})
    return false
  } finally {source?.close()}
}
