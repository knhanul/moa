import { PACKAGE_FORMAT, PACKAGE_SCHEMA_VERSION } from '@nuni-moa/core';

export { PACKAGE_FORMAT, PACKAGE_SCHEMA_VERSION };

export interface PackageManifestMemoEntry {
  id: string;
  htmlPath: string;
  metadataPath: string;
  updatedAt: string;
  contentHash: string;
}

export interface PackageManifestAttachmentEntry {
  id: string;
  path: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface PackageManifest {
  format: typeof PACKAGE_FORMAT;
  schema_version: typeof PACKAGE_SCHEMA_VERSION;
  package_id: string;
  source_type: 'web' | 'windows' | 'android' | 'other';
  source_store_id: string;
  exported_at: string;
  is_partial: boolean;
  counts: {
    memos: number;
    tags: number;
    attachments: number;
  };
  memos: PackageManifestMemoEntry[];
  attachments: PackageManifestAttachmentEntry[];
}

export interface PackageTagEntry {
  path: string;
  normalized_path: string;
  is_manual: boolean;
  is_favorite: boolean;
}

export interface PackageMemoAttachmentRef {
  id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  sort_order: number;
  is_inline: boolean;
  relative_path: string | null;
}

export interface PackageMemoMetadata {
  id: string;
  schema_version: number;
  revision: number;
  created_at: string;
  updated_at: string;
  custom_title: string | null;
  title: string;
  tag_paths: string[];
  attachments: PackageMemoAttachmentRef[];
  content_hash: string;
  base_hash: string | null;
  is_partial: boolean;
}

export interface PackageChecksums {
  algorithm: 'sha256';
  files: Record<string, string>;
}
