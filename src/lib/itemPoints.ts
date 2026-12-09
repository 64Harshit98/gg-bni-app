type PointsLine = {
    pointsPerUnit?: number; quantity?: number;
    tierId?: string; tierQuantity?: number;          // POS lines
    tierLabel?: string; unitMultiplier?: number;     // Catalogue lines
};

export const linePoints = (line: PointsLine): number => {
    const per = Number(line.pointsPerUnit) || 0;
    if (per <= 0) return 0;
    const qty = Number(line.quantity) || 0;
    // Pack/tier lines: quantity is packs, so multiply by pieces per pack.
    // (Catalogue's unitMultiplier is also 10 for a plain "box" item, so it only counts on a tier line.)
    const mult = line.tierId
        ? Number(line.tierQuantity) || 1
        : line.tierLabel
            ? Number(line.unitMultiplier) || 1
            : 1;
    return Math.max(0, Math.floor(per * qty * mult + 1e-9));
};

export const totalPoints = (lines: PointsLine[]): number =>
    lines.reduce((sum, l) => sum + linePoints(l), 0);