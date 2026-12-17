import type pg from 'pg';
import { config } from '../config.js';

export interface OcrProvider {
  readonly name: string;
  readonly isAvailable: boolean;
  extractText(imageBuffer: Buffer, mimeType: string): Promise<string>;
}

export class NoopOcrProvider implements OcrProvider {
  readonly name = 'none';
  readonly isAvailable = false;
  async extractText(): Promise<string> {
    throw new Error('OCR 제공자가 설정되지 않았습니다.');
  }
}

export function createOcrProvider(): OcrProvider {
  // Extensible hook for future local/external OCR providers (e.g., tesseract)
  return new NoopOcrProvider();
}

export interface AiProvider {
  readonly name: string;
  readonly isAvailable: boolean;
  suggestTags?(text: string, existingTags: string[]): Promise<string[]>;
  summarize?(text: string): Promise<string>;
}

export class NoopAiProvider implements AiProvider {
  readonly name = 'none';
  readonly isAvailable = false;
}

export function createAiProvider(): AiProvider {
  return new NoopAiProvider();
}

export async function requestOcrJob(
  pool: pg.Pool,
  provider: OcrProvider,
  userId: string,
  memoId: string,
  attachmentId: string,
): Promise<{ id: string; status: string }> {
  if (!provider.isAvailable || config.ocrProvider === 'none') {
    throw Object.assign(new Error('OCR 제공자가 설정되어 있지 않습니다.'), { statusCode: 503 });
  }
  const settingsRes = await pool.query<{ ocr_enabled: boolean }>(
    `SELECT ocr_enabled FROM user_settings WHERE user_id = $1`,
    [userId],
  );
  if (!settingsRes.rows[0]?.ocr_enabled) {
    throw Object.assign(new Error('설정에서 OCR 기능이 꺼져 있습니다.'), { statusCode: 403 });
  }

  const memoRes = await pool.query<{ id: string; external_ai_allowed: boolean; is_imported: boolean }>(
    `SELECT id, external_ai_allowed, is_imported FROM memos WHERE id = $1 AND user_id = $2`,
    [memoId, userId],
  );
  const memo = memoRes.rows[0];
  if (!memo) {
    throw Object.assign(new Error('메모를 찾을 수 없습니다.'), { statusCode: 404 });
  }
  if (!memo.external_ai_allowed) {
    throw Object.assign(new Error('외부 처리가 비활성화된 메모입니다(가져온 자료 포함).'), { statusCode: 403 });
  }

  const res = await pool.query<{ id: string; status: string }>(
    `INSERT INTO memo_ocr_results (user_id, memo_id, attachment_id, provider, status)
     VALUES ($1, $2, $3, $4, 'pending')
     RETURNING id, status`,
    [userId, memoId, attachmentId, provider.name],
  );
  return res.rows[0]!;
}
