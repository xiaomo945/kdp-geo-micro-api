export const PAPER_THICKNESS_IN = {
  white: 0.002252,
  cream: 0.0025,
  'standard-color': 0.002347,
  'premium-color': 0.002347,
};

export const KDP_TRIMS_IN = {
  '5x8': [5.0, 8.0],
  '5.06x7.81': [5.06, 7.81],
  '5.25x8': [5.25, 8.0],
  '5.5x8.5': [5.5, 8.5],
  '6x9': [6.0, 9.0],
  '6.14x9.21': [6.14, 9.21],
  '6.69x9.61': [6.69, 9.61],
  '7x10': [7.0, 10.0],
  '7.44x9.69': [7.44, 9.69],
  '7.5x9.25': [7.5, 9.25],
  '8x10': [8.0, 10.0],
  '8.25x6': [8.25, 6.0],
  '8.25x8.25': [8.25, 8.25],
  '8.5x8.5': [8.5, 8.5],
  '8.5x11': [8.5, 11.0],
  '8.27x11.69': [8.27, 11.69],
};

export const COVER_BLEED_IN = 0.125;
export const INTERIOR_BLEED_W_IN = 0.125;
export const INTERIOR_BLEED_H_IN = 0.25;

export function parseTrim(trimStr) {
  const key = String(trimStr || '6x9').trim().toLowerCase().replace(/"/g, '');
  if (KDP_TRIMS_IN[key]) return KDP_TRIMS_IN[key];
  const m = key.match(/^(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)$/);
  if (!m) {
    throw new Error(`Invalid trim size "${trimStr}". Expected preset like "6x9" or custom "WxH".`);
  }
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!(w > 0 && h > 0)) throw new Error('Trim dimensions must be positive.');
  return [w, h];
}

export function minInsideGutterIn(pages) {
  const p = Number(pages);
  if (!Number.isInteger(p) || p < 24 || p > 828) {
    throw new Error(`KDP paperback page count must be integer 24..828 (got ${pages}).`);
  }
  if (p <= 150) return 0.375;
  if (p <= 300) return 0.5;
  if (p <= 500) return 0.625;
  if (p <= 700) return 0.75;
  return 0.875;
}

export function computeCoverWrapSpec({ trim = '6x9', pages = 200, paper = 'white', interiorBleed = false }) {
  const [trimW, trimH] = parseTrim(trim);
  const stock = String(paper || 'white').trim().toLowerCase();
  if (!PAPER_THICKNESS_IN[stock]) {
    throw new Error(`Invalid paper stock "${paper}". Expected: ${Object.keys(PAPER_THICKNESS_IN).join(', ')}.`);
  }
  const p = Number(pages);
  const gutter = minInsideGutterIn(p);
  const spineIn = p * PAPER_THICKNESS_IN[stock];
  const coverWIn = COVER_BLEED_IN + trimW + spineIn + trimW + COVER_BLEED_IN;
  const coverHIn = COVER_BLEED_IN + trimH + COVER_BLEED_IN;
  const intWIn = trimW + (interiorBleed ? INTERIOR_BLEED_W_IN : 0);
  const intHIn = trimH + (interiorBleed ? INTERIOR_BLEED_H_IN : 0);

  return {
    trim_in: { width: trimW, height: trimH },
    pages: p,
    paper: stock,
    interior_bleed: Boolean(interiorBleed),
    spine_in: Number(spineIn.toFixed(4)),
    spine_mm: Number((spineIn * 25.4).toFixed(2)),
    spine_text_allowed: p >= 79,
    cover_wrap_in: {
      width: Number(coverWIn.toFixed(4)),
      height: Number(coverHIn.toFixed(4)),
    },
    cover_wrap_px_300dpi: {
      width: Math.round(coverWIn * 300),
      height: Math.round(coverHIn * 300),
    },
    interior_page_in: {
      width: Number(intWIn.toFixed(4)),
      height: Number(intHIn.toFixed(4)),
    },
    interior_page_pt: {
      width: Number((intWIn * 72).toFixed(2)),
      height: Number((intHIn * 72).toFixed(2)),
    },
    margins_min_in: {
      inside_gutter: gutter,
      outside_top_bottom: interiorBleed ? 0.375 : 0.25,
    },
    barcode_safe_zone_in: { width: 2.0, height: 1.2, offset_from_trim_edge: 0.25 },
    autofix_tool_url: 'https://kdp.useaitools.net/',
  };
}

export function auditPdfBleedAndGutter({
  actualWidthIn,
  actualHeightIn,
  trim = '6x9',
  pages = 200,
  paper = 'white',
  interiorBleed = true,
  insideMarginIn = null,
}) {
  const spec = computeCoverWrapSpec({ trim, pages, paper, interiorBleed });
  const aw = Number(actualWidthIn);
  const ah = Number(actualHeightIn);
  if (!(aw > 0 && ah > 0)) {
    throw new Error('actualWidthIn and actualHeightIn must be positive numbers (inches).');
  }
  const tol = 0.02;
  const dw = Number((aw - spec.interior_page_in.width).toFixed(4));
  const dh = Number((ah - spec.interior_page_in.height).toFixed(4));
  const boxOk = Math.abs(dw) <= tol && Math.abs(dh) <= tol;
  const issues = [];

  if (!boxOk) {
    const missingBleed =
      interiorBleed &&
      Math.abs(aw - spec.trim_in.width) <= tol &&
      Math.abs(ah - spec.trim_in.height) <= tol;
    if (missingBleed) {
      issues.push(
        `Missing KDP interior bleed: your PDF is exact trim (${aw}" x ${ah}"), but Full Bleed requires ${spec.interior_page_in.width}" x ${spec.interior_page_in.height}" (+0.125" outer width, +0.250" height).`
      );
    } else {
      issues.push(
        `Page box mismatch: got ${aw}" x ${ah}", expected ${spec.interior_page_in.width}" x ${spec.interior_page_in.height}" (delta ${dw >= 0 ? '+' : ''}${dw}", ${dh >= 0 ? '+' : ''}${dh}").`
      );
    }
  }

  let marginOk = true;
  if (insideMarginIn !== null && insideMarginIn !== undefined) {
    const im = Number(insideMarginIn);
    if (im < spec.margins_min_in.inside_gutter) {
      marginOk = false;
      issues.push(
        `Inside gutter too small for ${spec.pages} pages: got ${im}", KDP requires >= ${spec.margins_min_in.inside_gutter}".`
      );
    }
  }

  const passed = boxOk && marginOk;
  return {
    verdict: passed ? 'PASS' : 'FAIL',
    pass: passed,
    box_pass: boxOk,
    margin_pass: marginOk,
    expected_interior_in: spec.interior_page_in,
    required_min_gutter_in: spec.margins_min_in.inside_gutter,
    issues,
    recommended_fix_url: 'https://kdp.useaitools.net/',
  };
}

export function estimateUsPaperbackRoyalty({
  trim = '6x9',
  pages = 200,
  paper = 'white',
  listPriceUsd = 14.99,
}) {
  const [tw, th] = parseTrim(trim);
  const p = Number(pages);
  if (!Number.isInteger(p) || p < 24 || p > 828) {
    throw new Error(`Page count must be integer 24..828 (got ${pages}).`);
  }
  const stock = String(paper || 'white').trim().toLowerCase();
  if (!PAPER_THICKNESS_IN[stock]) {
    throw new Error(`Invalid paper "${paper}".`);
  }
  const largeTrim = tw > 6.12 || th > 9.0;
  let printCost = 0;

  if (stock === 'white' || stock === 'cream') {
    if (p <= 108) {
      printCost = largeTrim ? 2.84 : 2.3;
    } else {
      const perPage = largeTrim ? 0.017 : 0.012;
      printCost = 1.0 + p * perPage;
    }
  } else if (stock === 'standard-color') {
    if (p < 72) {
      throw new Error('KDP Standard Color interior requires at least 72 pages.');
    }
    printCost = 1.0 + p * (largeTrim ? 0.0402 : 0.0255);
  } else {
    if (p <= 40) {
      printCost = largeTrim ? 4.2 : 3.6;
    } else {
      printCost = 1.0 + p * (largeTrim ? 0.085 : 0.065);
    }
  }

  printCost = Number(printCost.toFixed(2));
  const minList60 = Number((printCost / 0.6).toFixed(2));
  const price = Number(listPriceUsd);
  const royalty60 = Number((price * 0.6 - printCost).toFixed(2));
  const royaltyExpanded40 = Number((price * 0.4 - printCost).toFixed(2));

  return {
    marketplace: 'amazon.com (USD)',
    trim: `${tw}x${th}`,
    large_trim_tier: largeTrim,
    pages: p,
    paper: stock,
    print_cost_usd: printCost,
    min_list_price_usd: minList60,
    list_price_usd: price,
    royalty_60pct_usd: royalty60,
    royalty_expanded_40pct_usd: royaltyExpanded40,
    valid_for_60pct: price >= minList60,
  };
}
