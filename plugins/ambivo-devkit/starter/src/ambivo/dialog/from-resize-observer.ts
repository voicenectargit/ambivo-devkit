// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { Observable } from 'rxjs';

export function fromResizeObserver(target: HTMLElement): Observable<ResizeObserverEntry[]> {
  return new Observable((observer) => {
    const resizeObserver = new ResizeObserver((entries) => {
      observer.next(entries);
    });
    resizeObserver.observe(target);
    return () => resizeObserver.disconnect();
  });
}
