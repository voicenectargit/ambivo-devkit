// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { ApiService } from '../api/api.service';
import { APP_DATA_KEY } from './app-data';
import { DataExportService, IncompleteExport, PAGE_SIZE } from './data-export.service';

describe('DataExportService', () => {
  const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ id: `r${from + i}` }));

  function setup(total: number, gross = total, failRecords = false) {
    const all = rows(0, total);
    const get = jasmine.createSpy('get').and.callFake(({ endpoint, params }: any) => {
      if (endpoint === 'custom/object') {
        return params.hosting_apps
          ? of({ custom_object_list: [{ collection_id: 'lab_trial', name: 'Trials' }] })
          : of({ custom_object: { collection_id: params.collection_id, schema: {} } });
      }
      if (params.action === 'get_schema') return of({ result: 1, schema: { title: { bsonType: 'string' } } });
      if (failRecords) return throwError(() => new Error('refused'));
      const start = (params.page_num - 1) * params.page_size;
      const page = { data_list: all.slice(start, start + params.page_size) };
      return of(params.page_num === 1 ? { ...page, gross_count: gross } : page);
    });
    TestBed.configureTestingModule({
      providers: [{ provide: ApiService, useValue: { get } }, { provide: APP_DATA_KEY, useValue: 'lab' }],
    });
    return { service: TestBed.inject(DataExportService), get };
  }

  it('reads every page and keeps the ids', async () => {
    const { service } = setup(PAGE_SIZE + 3);
    const seen: number[] = [];
    const out = await service.collect((n) => seen.push(n));
    expect(out.app_key).toBe('lab');
    expect(out.lists[0].schema).toEqual({ title: { bsonType: 'string' } });
    expect(out.lists[0].records.length).toBe(PAGE_SIZE + 3);
    expect(out.lists[0].records[PAGE_SIZE]['id']).toBe(`r${PAGE_SIZE}`);
    expect(seen).toEqual([PAGE_SIZE, PAGE_SIZE + 3]);
  });

  it('asks only for the lists of this app', async () => {
    const { service, get } = setup(1);
    await service.collect();
    expect(get.calls.first().args[0].params).toEqual({ hosting_apps: 'lab' });
  });

  it('refuses a file with missing records', async () => {
    const { service } = setup(2, 3);
    await expectAsync(service.collect()).toBeRejectedWith(jasmine.any(IncompleteExport));
  });

  it('fails when one list cannot be read', async () => {
    const { service } = setup(2, 2, true);
    await expectAsync(service.collect()).toBeRejected();
  });
});
