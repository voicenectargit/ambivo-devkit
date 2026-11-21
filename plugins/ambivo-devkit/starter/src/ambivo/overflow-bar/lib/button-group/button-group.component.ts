// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  contentChildren,
  input,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { MatButtonAppearance, MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatBadgeModule } from '@angular/material/badge';
import { MatTooltipModule } from '@angular/material/tooltip';
import {
  ButtonAppearance,
  OverflowBarBaseComponent,
  OverflowBarItem,
} from '../base/overflow-bar-base.component';
import { ButtonGroupItemComponent } from './button-group-item.component';
import { MeasureWidthDirective } from '../directives/measure-width.directive';
import { LAYOUT_BUFFER } from '../utils/overflow-utils';

export interface ButtonGroupItem extends OverflowBarItem {
  appearance?: ButtonAppearance;
  iconButton?: boolean;
}

/**
 * Button group component with overflow handling
 * Usage with input:
 * <am-button-group [items]="myButtons" appearance="tonal" density="normal" />
 *
 * Usage with content projection:
 * <am-button-group appearance="tonal" density="normal">
 *   <am-button-group-item id="save" label="Save" icon="save" (activated)="save()" />
 *   <am-button-group-item id="delete" label="Delete" icon="delete" (activated)="delete()" />
 * </am-button-group>
 *
 * `fit`: as wide as its buttons, not as wide as the space it is given. Without it
 * the group takes whatever width its parent hands it and shows what fits there,
 * so it has to be the element that takes a row's slack. With it, something else
 * can take the slack (filters right-aligned beside the actions, say), and the
 * group still shrinks and folds into its menu when the row runs out of room.
 *
 * `appearance="pill"`: the buttons in a rounded track, the selected one `filled`
 * and `permanent`, so a narrow group shows it and folds the rest into •••.
 * <am-button-group appearance="pill" fit>
 *   <am-button-group-item label="Week" appearance="filled" permanent />
 *   <am-button-group-item label="Month" />
 * </am-button-group>
 */
@Component({
  selector: 'am-button-group',
  imports: [
    CommonModule,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MatBadgeModule,
    MatTooltipModule,
    MeasureWidthDirective,
  ],
  host: {
    '[class.fit]': 'fit()',
    '[style.inline-size.px]': 'fit() ? naturalWidth() : null',
  },
  templateUrl: './button-group.component.html',
  styleUrls: ['./button-group.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ButtonGroupComponent extends OverflowBarBaseComponent<
  ButtonGroupItem,
  ButtonGroupItemComponent
> {
  // Button-specific inputs
  appearance = input<ButtonAppearance>('tonal');
  iconOnly = input<boolean>(false);
  /** Size to the buttons, all shown, rather than to the parent; see the class doc. */
  fit = input(false, { transform: booleanAttribute });

  // Buttons have gaps between them; a pill's touch in their track
  protected override get itemGap(): number {
    return this.appearance() === 'pill' ? 0 : 8;
  }

  // Content children for template-defined buttons
  protected templateItems = contentChildren(ButtonGroupItemComponent);

  /**
   * The width every button needs to show, by the same sum the overflow check uses
   * to decide that they all fit (each item and its gap, plus the buffer). Null
   * until the buttons are measured, so the group lays out naturally first.
   */
  protected naturalWidth = computed(() => {
    const widths = this.widths();
    const items = this.sortedItems().filter((i) => !i.menuOnly);
    if (!items.length || items.some((i) => !widths.has(i.id))) return null;
    const used = items.reduce((sum, i) => sum + (widths.get(i.id) ?? 0) + this.itemGap, 0);
    const menu = this.sortedItems().some((i) => i.menuOnly)
      ? (widths.get('__more__') ?? 40) + this.itemGap
      : 0;
    // A pill's track pads its buttons, 3px a side (the scss).
    const track = this.appearance() === 'pill' ? 6 : 0;
    return Math.ceil(used + menu + LAYOUT_BUFFER + track);
  });

  // Check if should show label (not icon-only mode)
  showLabel = computed(() => !this.iconOnly());

  /** The item's Material appearance: in a `pill` group, `text` unless the item names its own. */
  protected matAppearance(item: ButtonGroupItem): MatButtonAppearance {
    const appearance = item.appearance ?? this.appearance();
    return appearance === 'pill' ? 'text' : appearance;
  }
}
