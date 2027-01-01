import fs from 'node:fs';
import path from 'node:path';
import { isTamilBibleFont, isKnownBaminiFont } from './bamini.js';

/**
 * Shared predicate checking whether a font name uses legacy Bamini encoding.
 */
export const isBamini = (f) => isTamilBibleFont(f) || isKnownBaminiFont(f);

/**
 * Parses boolean-like query parameters ('true', '1', 'yes', 'false', '0', 'no').
 */
export function parseBoolParam(val)
{
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return undefined;
}

/**
 * Splits a semicolon-delimited text field into trimmed non-empty values.
 */
export function splitSemicolonField(val)
{
  if (!val || typeof val !== 'string') return [];
  return val.split(';').map(s => s.trim()).filter(Boolean);
}

/**
 * Reads and parses a JSON file if it exists. Returns undefined if the file does not exist.
 */
export function readJsonFile(filePath)
{
  if (!fs.existsSync(filePath)) return undefined;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

/**
 * Writes JSON data pretty-printed with 2-space indentation.
 */
export function writeJsonFile(filePath, data)
{
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Creates a timestamped backup of the songs SQLite database inside data/backups.
 * Uses VACUUM INTO when a database handle is provided, falling back to file copy.
 */
export function createSongsDbBackupFile(dataDir, songsDbFileName = 'songs.db', db = null, options = {})
{
  const {
    prefix = 'songs-backup-',
    checkpointOnFallback = false,
    returnFullPath = false,
    silent = false
  } = options;

  try
  {
    const backupDir = path.join(dataDir, 'backups');
    if (!fs.existsSync(backupDir))
    {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFileName = `${prefix}${timestamp}.db`;
    const backupPath = path.join(backupDir, backupFileName);
    const safeSqlPath = backupPath.replace(/'/g, "''");

    if (db && typeof db.exec === 'function')
    {
      try
      {
        db.exec(`VACUUM INTO '${safeSqlPath}'`);
        return returnFullPath ? backupPath : backupFileName;
      }
      catch (vacErr)
      {
        if (silent)
        {
          console.warn('VACUUM INTO fallback to file copy:', vacErr.message);
        }
        else if (checkpointOnFallback)
        {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        }
      }
    }

    const sourcePath = path.join(dataDir, songsDbFileName);
    if (fs.existsSync(sourcePath))
    {
      fs.copyFileSync(sourcePath, backupPath);
      return returnFullPath ? backupPath : backupFileName;
    }

    if (!silent)
    {
      fs.copyFileSync(sourcePath, backupPath);
    }
  }
  catch (err)
  {
    if (!silent) throw err;
    console.error('Silent songs database backup error:', err);
  }
  return null;
}
