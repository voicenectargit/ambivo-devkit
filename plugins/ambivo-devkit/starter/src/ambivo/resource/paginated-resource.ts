// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { computed, linkedSignal, Signal, signal } from '@angular/core';
import { map, Observable, of, startWith } from 'rxjs';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { deepEqual } from 'fast-equals';
import { indicate } from '@am/shared/utils/rxjs';
import { PaginatedRequest, PaginatedResponse } from '@am/shared/utils/types';
import { AbstractResource } from './abstract-resource.interface';

type ExtractResponseType<T> = T extends Observable<PaginatedResponse<infer R>> ? R : never;

interface PaginatedResourceConfig<
  TLoader extends (payload: any) => Observable<PaginatedResponse<any>>,
  TOutput = ExtractResponseType<ReturnType<TLoader>>,
> {
  pageSize: number | (() => number);
  params?: () => any;
  stream: TLoader;
  map?: (value: ExtractResponseType<ReturnType<TLoader>>) => TOutput;
}

export function paginatedResource<
  TLoader extends (payload: any) => Observable<PaginatedResponse<any>>,
  TOutput = ExtractResponseType<ReturnType<TLoader>>,
>(config: PaginatedResourceConfig<TLoader, TOutput>) {
  return new PaginatedResource<TLoader, TOutput>(config);
}

export class PaginatedResource<
  TLoader extends (payload: any) => Observable<PaginatedResponse<any>>,
  TOutput = ExtractResponseType<ReturnType<TLoader>>,
> implements
    AbstractResource<
      TOutput,
      PaginatedRequest & Record<string, any>,
      PaginatedResponse<ExtractResponseType<ReturnType<TLoader>>>
    >
{
  request: () => any = () => ({});
  loader!: TLoader;
  map: (value: ExtractResponseType<ReturnType<TLoader>>) => TOutput;
  isLoading = signal(false);
  pageSizeSource = signal<number | (() => number)>(20);
  pageSize = computed(() => {
    const source = this.pageSizeSource();
    return typeof source === 'function' ? source() : source;
  });
  // Compared by value: `params` builds a fresh object on every run, so an unrelated
  // signal it happens to read (e.g. a view config rebuilt by a column resize) would
  // otherwise reset the page and refetch identical data.
  private requestValue = computed(() => this.request(), { equal: deepEqual });
  pageIndex = linkedSignal({ source: this.requestValue, computation: () => 0 });
  payload = computed(
    () => ({
      ...this.requestValue(),
      pageSize: this.pageSize(),
      pageIndex: this.pageIndex(),
    }),
    { equal: deepEqual },
  );

  /**
   * Why the last read failed, or `undefined` — as `rxResource`'s `error()`: an
   * `Error`, with anything else wrapped in one; cleared when the
   * params change, kept through a `reload()` until it settles.
   *
   * ⚠ UNLIKE `rxResource`, THE PAGE STILL READS AS EMPTY (`data` is `[]`, `isEmpty`
   * is true) instead of `value()` throwing. Most consumers never read `error()`,
   * and they keep their empty state. A list that reads it can say "could not load".
   */
  readonly error = signal<Error | undefined>(undefined);

  /** Bumped by `reload()`: the same payload, read again. */
  private reloads = signal(0);
  private load = computed(() => ({ params: this.payload(), reload: this.reloads() }));
  /** The payload of the last read, to tell a new request from a reload. */
  private lastParams: unknown;

  /**
   * TODO: Remove missing "count" patch after API improved
   */
  response: Signal<PaginatedResponse<ExtractResponseType<ReturnType<TLoader>>> | undefined> =
    toSignal(
      toObservable(this.load).pipe(
        switchMap(({ params }) => {
          if (params !== this.lastParams) this.error.set(undefined);
          this.lastParams = params;
          return this.loader(params).pipe(
            indicate(this.isLoading),
            map((res) => ({ ...res, count: params.pageIndex ? this.totalCount() : res.count })),
            tap(() => this.error.set(undefined)),
            catchError((error: unknown) => {
              this.error.set(error instanceof Error ? error : new Error(String(error)));
              return of({ count: 0, data: [] as ExtractResponseType<ReturnType<TLoader>>[] });
            }),
            params.pageIndex === 0 ? startWith(undefined) : map((v) => v),
          );
        }),
      ),
    );

  data = computed<TOutput[] | undefined>(() => {
    const responseData = this.response()?.data;
    return responseData ? responseData.map((item) => this.map(item)) : undefined;
  });

  totalCount = computed(() => this.response()?.count ?? 0);
  totalPages = computed(() => Math.ceil(this.totalCount() / this.pageSize()));
  hasNextPage = computed(() => this.pageIndex() < this.totalPages() - 1);
  hasPrevPage = computed(() => this.pageIndex() > 0);
  // Still true when the read failed: a consumer that does not read `error()` keeps
  // its empty state. Records-list checks `error()` first.
  isEmpty = computed(() => !this.isLoading() && this.data()?.length === 0);

  constructor(config: PaginatedResourceConfig<TLoader, TOutput>) {
    this.pageSizeSource.set(config.pageSize);
    this.loader = config.stream;
    this.map = config.map ?? ((value) => value as unknown as TOutput);
    if (config.params) this.request = config.params;
  }

  /**
   * Read the same page again — as `rxResource.reload()`: `false`, and nothing
   * happens, while a read is in flight.
   */
  reload(): boolean {
    if (this.isLoading()) return false;
    this.reloads.update((n) => n + 1);
    return true;
  }

  nextPage(): void {
    if (this.hasNextPage()) {
      this.pageIndex.set(this.pageIndex() + 1);
    }
  }

  prevPage(): void {
    if (this.hasPrevPage()) {
      this.pageIndex.set(this.pageIndex() - 1);
    }
  }

  goToPage(pageIndex: number): void {
    if (pageIndex >= 0 && pageIndex < this.totalPages()) {
      this.pageIndex.set(pageIndex);
    }
  }

  setPageSize(pageSize: number): void {
    this.pageSizeSource.set(pageSize);
    this.pageIndex.set(0);
  }

  setPage(page: { pageSize: number; pageIndex: number }): void {
    this.pageSizeSource.set(page.pageSize);
    this.pageIndex.set(page.pageIndex);
  }
}
