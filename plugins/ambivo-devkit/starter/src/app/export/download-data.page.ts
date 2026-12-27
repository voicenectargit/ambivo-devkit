// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { from } from 'rxjs';
import { indicate } from '@am/shared/utils/rxjs';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { InsetDirective, StackDirective, SurfaceDirective } from '@am/crm/ui/layout';
import { APP_DATA_KEY } from '../core/export/app-data';
import { DataExport, DataExportService, IncompleteExport } from '../core/export/data-export.service';
import { AuthService } from '../core/auth/auth.service';

/** Company admins save everything the app stores as one file. */
@Component({
  selector: 'app-download-data-page',
  imports: [MatButtonModule, RouterLink, InsetDirective, StackDirective, SurfaceDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main amInset="lg" amStack>
      <section amSurface amInset="lg" amStack>
        <h1 class="mat-headline-small" i18n>Download data</h1>
        @if (!appKey) {
          <p i18n>This app has no data of its own.</p>
        } @else if (!auth.user()?.isAdmin) {
          <p i18n>Only a company admin can download the data.</p>
        } @else {
          <p i18n>Saves this app's records and fields as one JSON file. Files and comments on records are left out.</p>
          <button mat-flat-button type="button" [disabled]="busy()" (click)="download()" i18n>Download</button>
          @if (busy()) {
            <p role="status" i18n>Records read so far: {{ count() }}</p>
          }
          @if (done(); as result) {
            <p role="status" i18n>Downloaded. Records: {{ result.records }}. Lists: {{ result.lists }}.</p>
          }
          @if (error()) {
            <p role="alert">{{ error() }}</p>
          }
        }
        <a mat-button routerLink="/" i18n>Back</a>
      </section>
    </main>
  `,
})
export class DownloadDataPage {
  protected auth = inject(AuthService);
  protected appKey = inject(APP_DATA_KEY);
  private exporter = inject(DataExportService);
  private destroyRef = inject(DestroyRef);

  protected busy = signal(false);
  protected count = signal(0);
  protected done = signal<{ records: number; lists: number } | null>(null);
  protected error = signal('');

  protected download(): void {
    this.count.set(0);
    this.done.set(null);
    this.error.set('');
    from(this.exporter.collect((n) => this.count.set(n)))
      .pipe(indicate(this.busy), takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (data) => {
          this.save(data);
          this.done.set({ records: data.lists.reduce((sum, l) => sum + l.records.length, 0), lists: data.lists.length });
        },
        error: (err: Error) =>
          this.error.set(
            err instanceof IncompleteExport
              ? $localize`Records in ${err.list}:list: changed during the download. Try again.`
              : err.message,
          ),
      });
  }

  protected save(data: DataExport): void {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${data.app_key}-data-${data.exported_at.slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }
}
