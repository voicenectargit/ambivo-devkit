// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { APP_DATA_KEY } from '../core/export/app-data';
import { DataExportService, IncompleteExport } from '../core/export/data-export.service';
import { AuthService } from '../core/auth/auth.service';
import { DownloadDataPage } from './download-data.page';

describe('DownloadDataPage', () => {
  function render(isAdmin: boolean, collect = jasmine.createSpy('collect')) {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: APP_DATA_KEY, useValue: 'lab' },
        { provide: AuthService, useValue: { user: () => ({ isAdmin }) } },
        { provide: DataExportService, useValue: { collect } },
      ],
    });
    const fixture = TestBed.createComponent(DownloadDataPage);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement, collect };
  }

  it('offers the download to a company admin only', () => {
    const { element } = render(false);
    expect(element.querySelector('button')).toBeNull();
    expect(element.textContent).toContain('Only a company admin');
  });

  it('saves no file when records are missing', async () => {
    const collect = jasmine.createSpy('collect').and.rejectWith(new IncompleteExport('Trials'));
    const { fixture, element } = render(true, collect);
    const save = spyOn(fixture.componentInstance as any, 'save');
    element.querySelector('button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(save).not.toHaveBeenCalled();
    expect(element.textContent).toContain('Records in Trials changed during the download');
  });

  it('says how many records it saved', async () => {
    const data = { app_key: 'lab', exported_at: '2026-12-26T00:00:00Z', lists: [{ definition: {}, schema: {}, records: [{}, {}] }] };
    const { fixture, element } = render(true, jasmine.createSpy('collect').and.resolveTo(data));
    spyOn(fixture.componentInstance as any, 'save');
    element.querySelector('button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.textContent).toContain('Records: 2. Lists: 1.');
  });
});
