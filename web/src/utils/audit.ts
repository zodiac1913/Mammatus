import { db } from "../db/client";

export async function logAudit(userId: string, action: string, fileName?: string, filePath?: string, details?: string) {
  await db`
    INSERT INTO audit_log (user_id, action, file_name, file_path, details)
    VALUES (${userId}, ${action}, ${fileName || null}, ${filePath || null}, ${details || null})
  `;
}
