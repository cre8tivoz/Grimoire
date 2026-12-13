import { invoke } from "@tauri-apps/api/core";

export type ProjectBackup = {
  fileName: string;
  /** Unix seconds, read from the backup file name. */
  createdAt: string;
  sizeBytes: number;
  kind: string;
};

export type RestoreBackupResponse = {
  restoredFrom: string;
  safetyBackup: string | null;
};

export async function listProjectBackups(projectPath: string): Promise<ProjectBackup[]> {
  return invoke<ProjectBackup[]>("project_backups_list", { projectPath });
}

export async function createProjectBackup(projectPath: string): Promise<ProjectBackup> {
  return invoke<ProjectBackup>("project_backup_create", { projectPath });
}

/** Creates a backup at most once an hour. Returns null when one is not due. */
export async function createSessionBackup(projectPath: string): Promise<ProjectBackup | null> {
  return invoke<ProjectBackup | null>("project_backup_session", { projectPath });
}

export async function restoreProjectBackup(
  projectPath: string,
  fileName: string,
): Promise<RestoreBackupResponse> {
  return invoke<RestoreBackupResponse>("project_backup_restore", { projectPath, fileName });
}
