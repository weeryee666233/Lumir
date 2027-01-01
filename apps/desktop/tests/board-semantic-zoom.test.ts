import { describe, expect, it } from 'vitest';
import {
  BOARD_TIER_SNAP_ZOOMS,
  computeAdaptiveDotGridSpacing,
  computeBezierHandleDistance,
  computeEdgeEndPullback,
  computeEdgeLabelMaxWidth,
  computeEdgeLabelScale,
  computeSectionMacroCoverLayout,
  computeSectionTitleScale,
  computeWheelZoomFactor,
  normalizeWheelDeltaY,
  rectIntersectsBoardViewport,
  resolveBoardCardLod,
  resolveBoardZoomTier,
  shouldHideCrampedEdgeLabel,
  shouldHideSubSectionInMacro,
  shouldShowEdgeLabelAtZoom,
  shouldShowSectionMacroCover,
} from '@lumir/core/domain/boardSemanticZoom';

describe('Board Semantic Zoom · 4-Tier LOD', () => {
  it('resolves zoom tiers monotonically across the four board granularities', () => {
    expect(resolveBoardZoomTier(0.25)).toBe(1);
    expect(resolveBoardZoomTier(BOARD_TIER_SNAP_ZOOMS[1])).toBe(1);
    expect(resolveBoardZoomTier(BOARD_TIER_SNAP_ZOOMS[2])).toBe(2);
    expect(resolveBoardZoomTier(BOARD_TIER_SNAP_ZOOMS[3])).toBe(3);
    expect(resolveBoardZoomTier(BOARD_TIER_SNAP_ZOOMS[4])).toBe(4);
    expect(resolveBoardZoomTier(2.1)).toBe(4);
  });

  it('keeps user displayMode untouched when semantic zoom is disabled', () => {
    for (const zoom of [0.3, 0.6, 1.0, 1.7]) {
      const res = resolveBoardCardLod({
        zoom,
        enabled: false,
        itemDisplayMode: 'compact',
        inSection: true,
        isActive: false,
        inViewport: true,
      });
      expect(res.lod).toBe('normal');
      expect(res.effectiveDisplayMode).toBe('compact');
    }
  });

  it('transitions cards non-destructively across L1 Macro, L2 Outline, L3 Summary, and L4 Reading', () => {
    // L1: card inside section becomes macro_ghost; ungrouped or active becomes macro_landmark
    expect(
      resolveBoardCardLod({
        zoom: 0.34,
        enabled: true,
        itemDisplayMode: 'compact',
        inSection: true,
        isActive: false,
        inViewport: true,
      }).lod,
    ).toBe('macro_ghost');

    expect(
      resolveBoardCardLod({
        zoom: 0.34,
        enabled: true,
        itemDisplayMode: 'compact',
        inSection: false,
        isActive: false,
        inViewport: true,
      }).lod,
    ).toBe('macro_landmark');

    // L2: all cards switch to clean outline LOD
    const l2 = resolveBoardCardLod({
      zoom: 0.62,
      enabled: true,
      itemDisplayMode: 'compact',
      inSection: true,
      isActive: false,
      inViewport: true,
    });
    expect(l2.lod).toBe('outline');
    expect(l2.effectiveDisplayMode).toBe('folded');

    // L3: standard working view respects item's own displayMode
    const l3 = resolveBoardCardLod({
      zoom: 1.0,
      enabled: true,
      itemDisplayMode: 'compact',
      inSection: true,
      isActive: false,
      inViewport: true,
    });
    expect(l3.lod).toBe('normal');
    expect(l3.effectiveDisplayMode).toBe('compact');

    // L4: visible compact card auto-expands to full reading; off-screen stays compact; explicitly folded stays folded
    const l4Visible = resolveBoardCardLod({
      zoom: 1.56,
      enabled: true,
      itemDisplayMode: 'compact',
      inSection: true,
      isActive: false,
      inViewport: true,
    });
    expect(l4Visible.lod).toBe('reading');
    expect(l4Visible.effectiveDisplayMode).toBe('full');

    const l4Offscreen = resolveBoardCardLod({
      zoom: 1.56,
      enabled: true,
      itemDisplayMode: 'compact',
      inSection: true,
      isActive: false,
      inViewport: false,
    });
    expect(l4Offscreen.effectiveDisplayMode).toBe('compact');

    const l4ExplicitFolded = resolveBoardCardLod({
      zoom: 1.56,
      enabled: true,
      itemDisplayMode: 'folded',
      inSection: true,
      isActive: false,
      inViewport: true,
    });
    expect(l4ExplicitFolded.effectiveDisplayMode).toBe('folded');
  });

  it('controls section macro covers, nested sub-section visibility, edge labels, and viewport intersection', () => {
    expect(shouldShowSectionMacroCover(0, false, 1, true)).toBe(true);
    expect(shouldShowSectionMacroCover(0, true, 1, true)).toBe(false);
    expect(shouldShowSectionMacroCover(1, false, 1, true)).toBe(false);
    expect(shouldShowSectionMacroCover(0, false, 2, true)).toBe(false);
    expect(shouldShowSectionMacroCover(0, false, 1, false)).toBe(false);

    expect(shouldHideSubSectionInMacro(1, 1, true)).toBe(true);
    expect(shouldHideSubSectionInMacro(0, 1, true)).toBe(false);
    expect(shouldHideSubSectionInMacro(1, 2, true)).toBe(false);

    expect(shouldShowEdgeLabelAtZoom(1, true, false, false)).toBe(false);
    expect(shouldShowEdgeLabelAtZoom(1, false, false, false)).toBe(false);
    expect(shouldShowEdgeLabelAtZoom(1, true, true, false)).toBe(true);
    expect(shouldShowEdgeLabelAtZoom(1, false, true, false)).toBe(true);
    expect(shouldShowEdgeLabelAtZoom(2, true, false, false)).toBe(true);
    expect(shouldShowEdgeLabelAtZoom(2, false, false, false)).toBe(true);

    expect(computeEdgeLabelScale(1.0, false)).toBe(1);
    expect(computeEdgeLabelScale(0.62, false)).toBeLessThan(0.75);
    expect(computeEdgeLabelScale(0.62, true)).toBe(1);
    expect(computeEdgeLabelMaxWidth(40, 0, 1.0, false)).toBeLessThanOrEqual(52);
    expect(computeEdgeLabelMaxWidth(40, 0, 1.0, true)).toBe(240);
    expect(computeEdgeLabelMaxWidth(0, 60, 1.0, false)).toBe(152);
    expect(shouldHideCrampedEdgeLabel(20, false)).toBe(true);
    expect(shouldHideCrampedEdgeLabel(20, true)).toBe(false);

    // Short opposing gaps at L1 zoom must not overshoot or invert arrows
    expect(computeEdgeEndPullback({ x: 0, y: 0 }, { x: 8, y: 0 })).toBe(2);
    expect(computeEdgeEndPullback({ x: 0, y: 0 }, { x: 100, y: 0 })).toBe(4);
    expect(
      computeBezierHandleDistance({ x: 0, y: 0 }, { x: 45, y: 18 }, { x: 0, y: 1 }, { x: 0, y: -1 }),
    ).toBeLessThanOrEqual(10);
    expect(
      computeBezierHandleDistance({ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 1, y: 0 }, { x: -1, y: 0 }),
    ).toBeLessThanOrEqual(6);
    expect(
      computeBezierHandleDistance({ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 1, y: 0 }, { x: -1, y: 0 }),
    ).toBe(120);

    // L1 macro poster limits bullet count so footer stays inside bounds
    const compactMacro = computeSectionMacroCoverLayout(0.22, 360, 0);
    expect(compactMacro.showFooter).toBe(true);
    expect(compactMacro.maxBullets).toBeLessThanOrEqual(2);
    const tallMacro = computeSectionMacroCoverLayout(0.22, 480, 0);
    expect(tallMacro.maxBullets).toBe(4);

    // Excalidraw-style adaptive dot-grid spacing stays >= 16px at 22% zoom (zero moiré)
    expect(computeAdaptiveDotGridSpacing(0.22)).toBeCloseTo(88 * 0.22, 2);
    expect(computeAdaptiveDotGridSpacing(0.62)).toBeCloseTo(44 * 0.62, 2);
    expect(computeAdaptiveDotGridSpacing(1.0)).toBe(22);

    // Wheel deltaMode normalization (LINE/PAGE) and spike clamping
    expect(normalizeWheelDeltaY(3, 1)).toBe(48);
    expect(normalizeWheelDeltaY(1, 2)).toBe(220);
    expect(normalizeWheelDeltaY(1200, 0)).toBe(220);
    expect(computeWheelZoomFactor(1200, 0, true)).toBeGreaterThan(0.5);

    expect(computeSectionTitleScale(1.0, true)).toBe(1);
    expect(computeSectionTitleScale(0.5, true)).toBeGreaterThan(1.3);

    expect(
      rectIntersectsBoardViewport(
        { x: 100, y: 100, width: 248, height: 148 },
        { x: 0, y: 0, zoom: 1.5 },
        { width: 1200, height: 800 },
      ),
    ).toBe(true);
    expect(
      rectIntersectsBoardViewport(
        { x: 5000, y: 5000, width: 248, height: 148 },
        { x: 0, y: 0, zoom: 1.5 },
        { width: 1200, height: 800 },
      ),
    ).toBe(false);
  });
});
