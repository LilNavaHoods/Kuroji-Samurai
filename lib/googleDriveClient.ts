import {
  sanitizeGrainradSettings,
  type GrainradSettings,
} from '../src/graphics/grainradPresets';
import type { RenderMode } from '../src/graphics/Renderer';

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface KurojiDrivePresetPayload {
  format: 'kuroji-grainrad-preset';
  version: 1;
  savedAt: string;
  renderMode: RenderMode;
  settings: GrainradSettings;
}

export class DriveApiError extends Error {
  public readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

const VALID_RENDER_MODES: ReadonlySet<string> = new Set([
  'SURFACE_ASCII_3D',
  'PURE_ASCII',
  'MATRIX',
  'RAW_3D',
  'LEGACY_SURFACE',
  'WIREFRAME',
]);

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function buildDriveListQuery(search: string, presetsOnly: boolean): string {
  const clauses: string[] = ['trashed = false'];
  const trimmed = search.trim();
  if (trimmed.length > 0) {
    clauses.push(`name contains '${escapeDriveQueryLiteral(trimmed)}'`);
  }
  if (presetsOnly) {
    clauses.push("(mimeType = 'application/json' or name contains '.json')");
  }
  return clauses.join(' and ');
}

export function formatDriveFileSize(rawBytes?: string): string {
  if (!rawBytes) return '—';
  const bytes = Number(rawBytes);
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function parseKurojiDrivePresetPayload(rawJson: string): {
  settings: GrainradSettings;
  renderMode?: RenderMode;
} | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    // Support both wrapped KurojiDrivePresetPayload and raw GrainradSettings objects
    const candidateSettings =
      parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)
        ? (parsed.settings as Partial<GrainradSettings>)
        : (parsed as Partial<GrainradSettings>);

    const hasKnownKey =
      'presetId' in candidateSettings ||
      'asciiScale' in candidateSettings ||
      'colorMode' in candidateSettings ||
      'renderMode' in candidateSettings ||
      'characterSetId' in candidateSettings;

    if (!hasKnownKey) {
      return null;
    }

    const sanitized = sanitizeGrainradSettings(candidateSettings);
    const maybeRenderMode =
      typeof parsed.renderMode === 'string' && VALID_RENDER_MODES.has(parsed.renderMode)
        ? (parsed.renderMode as RenderMode)
        : undefined;

    return {
      settings: sanitized,
      renderMode: maybeRenderMode,
    };
  } catch {
    return null;
  }
}

export function createKurojiPresetJson(
  settings: GrainradSettings,
  renderMode: RenderMode
): string {
  const payload: KurojiDrivePresetPayload = {
    format: 'kuroji-grainrad-preset',
    version: 1,
    savedAt: new Date().toISOString(),
    renderMode,
    settings: sanitizeGrainradSettings(settings),
  };
  return JSON.stringify(payload, null, 2);
}

async function handleDriveResponse(response: Response): Promise<Response> {
  if (response.ok) return response;
  let detail = `Google Drive HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { error?: { message?: string } };
    if (body?.error?.message) {
      detail = body.error.message;
    }
  } catch {
    // Ignore non-JSON error payloads
  }
  throw new DriveApiError(detail, response.status);
}

export async function listDriveFiles(
  accessToken: string,
  options: { search?: string; presetsOnly?: boolean; pageSize?: number } = {}
): Promise<DriveFileItem[]> {
  const q = buildDriveListQuery(options.search ?? '', Boolean(options.presetsOnly));
  const params = new URLSearchParams({
    q,
    pageSize: String(Math.max(1, Math.min(50, options.pageSize ?? 25))),
    orderBy: 'modifiedTime desc',
    fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink)',
  });

  const res = await handleDriveResponse(
    await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    })
  );

  const data = (await res.json()) as { files?: DriveFileItem[] };
  return Array.isArray(data.files) ? data.files : [];
}

export async function downloadDriveFileText(
  accessToken: string,
  fileId: string
): Promise<string> {
  const res = await handleDriveResponse(
    await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    )
  );
  return res.text();
}

function buildMultipartUploadBody(
  metadata: Record<string, unknown>,
  content: string | Blob,
  mimeType: string
): { body: Blob; boundary: string } {
  const boundary = `kuroji_drive_boundary_${Date.now().toString(36)}`;
  const metaHeader =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`;
  const closing = `\r\n--${boundary}--`;
  return {
    boundary,
    body: new Blob([metaHeader, content, closing]),
  };
}

export async function createDriveFile(
  accessToken: string,
  params: { name: string; mimeType: string; content: string | Blob }
): Promise<DriveFileItem> {
  const { body, boundary } = buildMultipartUploadBody(
    { name: params.name, mimeType: params.mimeType },
    params.content,
    params.mimeType
  );

  const res = await handleDriveResponse(
    await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    )
  );
  return (await res.json()) as DriveFileItem;
}

export async function updateDriveFileContent(
  accessToken: string,
  fileId: string,
  params: { name?: string; mimeType: string; content: string | Blob }
): Promise<DriveFileItem> {
  const metadata: Record<string, unknown> = { mimeType: params.mimeType };
  if (params.name) metadata.name = params.name;
  const { body, boundary } = buildMultipartUploadBody(
    metadata,
    params.content,
    params.mimeType
  );

  const res = await handleDriveResponse(
    await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,webViewLink`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    )
  );
  return (await res.json()) as DriveFileItem;
}

export async function deleteDriveFile(
  accessToken: string,
  fileId: string
): Promise<void> {
  await handleDriveResponse(
    await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      }
    )
  );
}
