// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { InjectionToken } from '@angular/core';

/**
 * The app_key from src/install/app-objects.json. Set it when the app gets its first custom object.
 * It turns on the "Download data" page for company admins. `npm run ambivo:check` compares the two.
 */
export const APP_KEY: string = '';

export const APP_DATA_KEY = new InjectionToken<string>('APP_DATA_KEY', { providedIn: 'root', factory: () => APP_KEY });
