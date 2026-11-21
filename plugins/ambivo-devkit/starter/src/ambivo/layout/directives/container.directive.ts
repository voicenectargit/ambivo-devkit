// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { Directive, ElementRef, inject, InjectionToken, input, Signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { debounceTime, distinctUntilChanged, map, merge, NEVER, share, skip, take } from 'rxjs';
import { fromResizeObserver } from '@am/shared/ui/common';

/** amContainer's width cap. */
export type ContainerSize = 'sm' | 'md' | 'lg' | 'xl' | 'full';

/**
 * The width of the nearest `amContainer`, in px; 0 until first measured. For the one
 * decision CSS cannot make — which slot a view is created in. Inside a component, layout
 * follows the responsive atom inputs and `amShowFrom`.
 */
export const CONTAINER_WIDTH = new InjectionToken<Signal<number>>('CONTAINER_WIDTH');

/**
 * amContainer — caps the readable content column while the surface behind
 * stays full-width. LEFT-aligned against the page gutter, by design:
 * a centred variable-width column makes the heading jump horizontally on
 * every route change. There is deliberately NO `align` input — centring is a
 * property of focus pages (sign-in, onboarding) and lives in page-owned CSS.
 *
 * Sizes are their own scale, NOT the viewport breakpoints (a container equal
 * to the breakpoint touches both edges at exactly that width).
 *
 * It is a query container, and it measures itself: `CONTAINER_WIDTH` below it is its width.
 * Every one measures, so a nested container hands its children its own width, which is
 * what CSS queries too.
 */
@Directive({
  selector: '[amContainer]',
  standalone: true,
  host: { '[attr.data-am-container]': 'amContainer()' },
  providers: [{ provide: CONTAINER_WIDTH, useFactory: () => inject(ContainerDirective).width }],
})
export class ContainerDirective {
  readonly amContainer = input<ContainerSize, ContainerSize | ''>('full', {
    transform: (v) => v || 'full',
  });

  // No ResizeObserver (jsdom, server): the width stays 0.
  private readonly width$ = (typeof ResizeObserver === 'undefined'
    ? NEVER
    : fromResizeObserver(inject(ElementRef).nativeElement)
  ).pipe(
    map(([entry]) => Math.round(entry.contentRect.width)),
    distinctUntilChanged(),
    share(),
  );

  /** First value immediate, then debounced. */
  readonly width = toSignal(
    merge(this.width$.pipe(take(1)), this.width$.pipe(skip(1), debounceTime(100))),
    { initialValue: 0 },
  );
}
