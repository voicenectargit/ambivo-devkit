// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from '../api/api.service';
import { APP_DATA_KEY } from './app-data';

export const PAGE_SIZE = 500;

export interface ExportedList {
  /** The custom object's definition: its links and settings. */
  definition: Record<string, unknown>;
  /** The object's fields and their types. The definition does not carry them. */
  schema: Record<string, unknown>;
  /** Every record, each with its `id`, so links between lists still work. */
  records: Record<string, unknown>[];
}

export interface DataExport {
  app_key: string;
  exported_at: string;
  lists: ExportedList[];
}

/** A list changed while it was being read, so the file would have gaps. */
export class IncompleteExport extends Error {
  constructor(readonly list: string) {
    super(`incomplete export of ${list}`);
  }
}

/**
 * Reads everything the app stores in its own custom objects. It never returns a partial result:
 * a failed call or a count that does not match throws. Files and comments on records are left out.
 */
@Injectable({ providedIn: 'root' })
export class DataExportService {
  private api = inject(ApiService);
  private appKey = inject(APP_DATA_KEY);

  async collect(onProgress: (records: number) => void = () => {}): Promise<DataExport> {
    const found = await firstValueFrom(
      this.api.get<{ custom_object_list?: { collection_id: string; name?: string }[] }>({
        endpoint: 'custom/object',
        params: { hosting_apps: this.appKey },
      }),
    );
    const lists: ExportedList[] = [];
    let total = 0;
    for (const { collection_id, name } of found.custom_object_list ?? []) {
      const one = await firstValueFrom(
        this.api.get<{ custom_object: Record<string, unknown> }>({ endpoint: 'custom/object', params: { collection_id } }),
      );
      const fields = await firstValueFrom(
        this.api.get<{ schema?: Record<string, unknown> }>({
          endpoint: 'custom/object/data',
          params: { collection_id, action: 'get_schema' },
        }),
      );
      if (!fields.schema) throw new IncompleteExport(name ?? collection_id);
      const records = await this.records(collection_id, name ?? collection_id, (n) => onProgress(total + n));
      total += records.length;
      lists.push({ definition: one.custom_object, schema: fields.schema, records });
    }
    return { app_key: this.appKey, exported_at: new Date().toISOString(), lists };
  }

  private async records(collection_id: string, name: string, onProgress: (n: number) => void) {
    const byId = new Map<string, Record<string, unknown>>();
    let expected = 0;
    for (let page_num = 1; ; page_num++) {
      const page = await firstValueFrom(
        this.api.get<{ data_list?: Record<string, unknown>[]; gross_count?: number }>({
          endpoint: 'custom/object/data',
          params: { collection_id, page_num, page_size: PAGE_SIZE, sort_dict: { _id: 1 } },
        }),
      );
      // The real total comes on the first page only.
      if (page_num === 1) expected = page.gross_count ?? -1;
      const rows = page.data_list ?? [];
      for (const row of rows) byId.set(String(row['id']), row);
      onProgress(byId.size);
      if (rows.length < PAGE_SIZE) break;
    }
    if (byId.size !== expected) throw new IncompleteExport(name);
    return [...byId.values()];
  }
}
