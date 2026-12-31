// Client-side PDF generators matching Android's exact layouts:
// - Normal Payroll: payroll/utils/PdfSlipGenerator.java (A4 595x842 pt)
// - Govt Payroll:   payroll_govt/utils/GovtPdfSlipGenerator.java (FORM-V, A4 595x842 pt)

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;

const MONTH_NAMES = [
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
];

function safeNum(val) {
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
}

function safeText(val) {
    if (val === undefined || val === null) return "";
    return String(val);
}

function hasText(val) {
    return val !== undefined && val !== null && String(val).trim().length > 0;
}

function stripPrefix(raw, prefix) {
    const t = safeText(raw).trim();
    if (!t) return "";
    return t.toLowerCase().startsWith(prefix.toLowerCase()) ? t.slice(prefix.length).trim() : t;
}

function formatMonthName(month) {
    return (month >= 1 && month <= 12) ? MONTH_NAMES[month] : String(month);
}

export function formatWagePeriod(month, year) {
    const mName = formatMonthName(month);
    return year > 0 ? `${mName} ${year}` : mName;
}

// 1st day of the following month (dd/MM/yyyy), matching both Android PDF generators.
export function formatDateOfIssue(month, year) {
    if (month >= 1 && month <= 12 && year > 0) {
        const nextMonth = month === 12 ? 1 : month + 1;
        const nextYear = month === 12 ? year + 1 : year;
        return `01/${String(nextMonth).padStart(2, "0")}/${String(nextYear).padStart(4, "0")}`;
    }
    const now = new Date();
    return `${String(now.getDate()).padStart(2, "0")}/${String(now.getMonth() + 1).padStart(2, "0")}/${now.getFullYear()}`;
}

function formatFixed2(val) {
    return safeNum(val).toFixed(2);
}

function formatSimple(val) {
    const d = safeNum(val);
    if (d === Math.trunc(d)) return String(Math.trunc(d));
    return d.toFixed(2);
}

function formatAmountGrouped(val) {
    return safeNum(val).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function formatSubItemLetter(index) {
    if (index < 0) return "";
    let out = "";
    let n = index;
    while (n >= 0) {
        out = String.fromCharCode(97 + (n % 26)) + out;
        n = Math.floor(n / 26) - 1;
    }
    return out;
}

function getEffectiveMonthlyRate(r) {
    const over = safeNum(r.currentMonthRate);
    return over > 0 ? over : safeNum(r.monthlyRate);
}

function getEffectiveStdDays(r) {
    const over = safeNum(r.currentMonthStandardDays);
    return over > 0 ? over : safeNum(r.standardDays);
}

function getEffectiveStdHours(r) {
    const over = safeNum(r.currentMonthStandardHours);
    return over > 0 ? over : safeNum(r.standardHours);
}

function getEffectiveHourlyRate(r) {
    const stored = safeNum(r.hourlyRate);
    if (stored > 0) return stored;
    const mRate = getEffectiveMonthlyRate(r);
    const sDays = getEffectiveStdDays(r);
    const sHrs = getEffectiveStdHours(r);
    return (mRate > 0 && sDays > 0 && sHrs > 0) ? (mRate / (sDays * sHrs)) : 0;
}

function sanitizeFileSegment(val) {
    const s = safeText(val).trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    return s || "worker";
}

export function getPayslipFileName(record, isGovt) {
    const prefix = isGovt ? "GovtPaymentSlip" : "PaymentSlip";
    const emp = sanitizeFileSegment(record.employeeId || record.identity || "worker");
    return `${prefix}_${emp}_${record.month}_${record.year}.pdf`;
}

function requireJsPdf() {
    const ctor = window.jspdf && window.jspdf.jsPDF;
    if (!ctor) {
        throw new Error("PDF library failed to load. Please check your internet connection and refresh.");
    }
    return ctor;
}

// ============================================================================
// 1. NORMAL PAYROLL SLIP (matches payroll/utils/PdfSlipGenerator.java 1:1)
// Note: uses "Rs. " because jsPDF built-in Helvetica has no Unicode U+20B9 glyph.
// ============================================================================

export function buildNormalPayrollPdf(record, company) {
    const JsPDF = requireJsPdf();
    const doc = new JsPDF({ orientation: "portrait", unit: "pt", format: [PAGE_WIDTH, PAGE_HEIGHT] });

    const x = 50;
    const rightX = 300;
    let y = 50;

    const setStyle = (size, bold = false) => {
        doc.setFont("helvetica", bold ? "bold" : "normal");
        doc.setFontSize(size);
        doc.setTextColor(0, 0, 0);
    };

    // Company Header
    setStyle(20, true);
    doc.text(safeText(company.companyName), x, y);

    setStyle(10, false);
    y += 20;
    if (hasText(company.phone)) {
        y += 15;
        doc.text(safeText(company.phone).replace(/[^\x20-\x7E]/g, "").trim(), x, y);
    }
    const emailClean = stripPrefix(company.email, "Email:");
    if (hasText(emailClean)) {
        y += 15;
        doc.text(`Email: ${emailClean}`, x, y);
    }
    const addrClean = stripPrefix(company.address, "Address:");
    if (hasText(addrClean)) {
        y += 15;
        doc.text(`Address: ${addrClean}`, x, y);
    }
    y += 15;

    // Title Row
    y += 30;
    setStyle(16, true);
    doc.text("WAGE / PAYMENT SLIP", x, y);
    setStyle(12, true);
    doc.text(`Month/Year: ${formatMonthName(record.month)} ${record.year}`, 380, y);

    // Worker Details
    y += 40;
    setStyle(12, true);
    doc.text("Worker Details", x, y);
    setStyle(12, false);
    y += 20;
    doc.text(`Name: ${safeText(record.workerName)}`, x, y);
    doc.text(`Employee ID: ${safeText(record.employeeId)}`, rightX, y);
    if (hasText(record.fatherSpouseName)) {
        y += 20;
        doc.text(`Father/Mother/Spouse: ${safeText(record.fatherSpouseName).trim()}`, x, y);
    }
    y += 20;
    doc.text(`Identity: ${hasText(record.identity) ? safeText(record.identity) : "N/A"}`, x, y);
    doc.text(`Designation: ${safeText(record.designation)}`, rightX, y);
    if (hasText(record.uanPf) || hasText(record.bankAccount)) {
        y += 20;
        if (hasText(record.uanPf)) {
            doc.text(`UAN: ${safeText(record.uanPf).trim()}`, x, y);
            if (hasText(record.bankAccount)) {
                doc.text(`Bank A/C: ${safeText(record.bankAccount).trim()}`, rightX, y);
            }
        } else {
            doc.text(`Bank A/C: ${safeText(record.bankAccount).trim()}`, x, y);
        }
    }
    y += 20;
    doc.text(`Site: ${safeText(record.siteId)}`, x, y);
    if (hasText(record.section)) {
        doc.text(`Section: ${safeText(record.section)}`, rightX, y);
    }

    // Attendance & Wage Structure
    const effMonthlyRate = getEffectiveMonthlyRate(record);
    const effStdDays = getEffectiveStdDays(record);
    const effStdHours = getEffectiveStdHours(record);
    const hrRate = getEffectiveHourlyRate(record);
    const otDoubleHrs = safeNum(record.otDouble);
    let otDoubleAmt = safeNum(record.otDoubleAmount);
    if (otDoubleAmt <= 0 && otDoubleHrs > 0 && hrRate > 0) {
        otDoubleAmt = otDoubleHrs * hrRate * 2;
    }

    y += 40;
    setStyle(12, true);
    doc.text("Attendance & Wage Structure", x, y);
    setStyle(12, false);
    y += 20;
    doc.text(`Monthly Rate: Rs. ${formatFixed2(effMonthlyRate)}`, x, y);
    doc.text(`Hourly Rate: Rs. ${record.hourlyRate === undefined || record.hourlyRate === null ? "" : formatFixed2(record.hourlyRate)}`, rightX, y);
    y += 20;
    doc.text(`Present Days: ${formatSimple(record.presentDays)}`, x, y);
    doc.text(`Total Hours: ${formatSimple(record.totalHours)}`, rightX, y);
    y += 20;
    if (effStdDays > 0) doc.text(`Std Days: ${formatSimple(effStdDays)}`, x, y);
    if (effStdHours > 0) doc.text(`Std Hours/Day: ${formatSimple(effStdHours)}`, rightX, y);
    if (effStdDays > 0 || effStdHours > 0) y += 20;

    doc.text(`Overtime Hours (1x): ${formatSimple(record.overtimeHours)}`, x, y);
    if (otDoubleHrs > 0) {
        doc.text(`OT Double (2x): ${formatSimple(otDoubleHrs)} hrs`, rightX, y);
    }

    // Earnings & Deductions Columns
    y += 40;
    setStyle(12, true);
    doc.text("Earnings", x, y);
    doc.text("Deductions", rightX, y);
    setStyle(12, false);
    y += 20;

    let earningY = y;
    let deductionY = y;

    const storedGross = safeNum(record.grossWages);
    const totalHoursVal = safeNum(record.totalHours);
    const expectedStdGross = totalHoursVal * hrRate;
    const displayGross = expectedStdGross > 0 ? expectedStdGross : storedGross;

    const drawEarning = (label, amt) => {
        if (earningY > PAGE_HEIGHT - 90) {
            doc.addPage([PAGE_WIDTH, PAGE_HEIGHT], "portrait");
            earningY = 50;
            deductionY = 50;
            setStyle(12, false);
        }
        doc.text(`${label}: Rs. ${formatFixed2(amt)}`, x, earningY);
        earningY += 20;
    };

    const drawDeduction = (label, amt) => {
        doc.text(`${label}: Rs. ${formatFixed2(amt)}`, rightX, deductionY);
        deductionY += 20;
    };

    drawEarning("Gross Wages", displayGross);
    if (otDoubleAmt > 0) drawEarning("OT Double Earnings (2x)", otDoubleAmt);
    if (safeNum(record.da) > 0) drawEarning("DA", record.da);
    if (safeNum(record.hra) > 0) drawEarning("HRA", record.hra);
    if (safeNum(record.specialAllowance) > 0) drawEarning("Special Allowance", record.specialAllowance);
    if (safeNum(record.bonus) > 0) drawEarning("Bonus", record.bonus);
    if (safeNum(record.leaveWithWages) > 0) drawEarning("Leave With Wages", record.leaveWithWages);
    if (safeNum(record.holidayWages) > 0) drawEarning("Holiday Wages", record.holidayWages);
    if (safeNum(record.otherEarnings) > 0) drawEarning("Other Earnings", record.otherEarnings);
    if (safeNum(record.adjustmentPreviousMonth) < 0) drawEarning("Adjustment (-)", record.adjustmentPreviousMonth);
    if (safeNum(record.roomRent) > 0) drawEarning("Room Rent", record.roomRent);

    let extraEarningSum = 0;
    if (Array.isArray(record.additionalEarnings)) {
        for (const item of record.additionalEarnings) {
            const amt = safeNum(item && item.amount);
            if (amt > 0) {
                drawEarning(safeText(item && item.name) || "Earning", amt);
                extraEarningSum += amt;
            }
        }
    }

    let dedSum = 0;
    [["PF", record.pf], ["ESIC", record.esic], ["PT", record.pt],
     ["Advance", record.advance], ["1st Wages", record.firstWages], ["2nd Wages", record.secondWages]
    ].forEach(([label, val]) => {
        const amt = safeNum(val);
        if (amt > 0) {
            drawDeduction(label, amt);
            dedSum += amt;
        }
    });
    if (Array.isArray(record.additionalDeductions)) {
        for (const item of record.additionalDeductions) {
            const amt = safeNum(item && item.amount);
            if (amt > 0) {
                drawDeduction(safeText(item && item.name) || "Deduction", amt);
                dedSum += amt;
            }
        }
    }

    const displayEarnings = displayGross + otDoubleAmt
        + safeNum(record.da) + safeNum(record.hra) + safeNum(record.specialAllowance)
        + safeNum(record.bonus) + safeNum(record.leaveWithWages) + safeNum(record.holidayWages)
        + safeNum(record.otherEarnings) + safeNum(record.adjustmentPreviousMonth) + safeNum(record.roomRent)
        + extraEarningSum;
    const displayDeductions = (record.totalDeductions !== undefined && record.totalDeductions !== null)
        ? safeNum(record.totalDeductions) : dedSum;
    const displayNet = displayEarnings - displayDeductions;

    y = Math.max(earningY, deductionY) + 20;
    if (y > PAGE_HEIGHT - 120) {
        doc.addPage([PAGE_WIDTH, PAGE_HEIGHT], "portrait");
        y = 60;
    }

    setStyle(12, true);
    doc.text(`Total Earnings: Rs. ${formatFixed2(displayEarnings)}`, x, y);
    doc.text(`Total Deductions: Rs. ${formatFixed2(displayDeductions)}`, rightX, y);

    y += 40;
    setStyle(16, true);
    doc.text(`NET PAYABLE: Rs. ${formatFixed2(displayNet)}`, x, y);

    y += 24;
    setStyle(11, false);
    doc.text(`Date of issue: ${formatDateOfIssue(record.month, record.year)}`, x, y);

    y += 20;
    setStyle(10, false);
    doc.text("* This is a computer generated document and does not require a physical signature.", x, y);

    return doc;
}

// ============================================================================
// 2. GOVT PAYROLL FORM-V WAGE SLIP (matches GovtPdfSlipGenerator.java 1:1)
// ============================================================================

function buildGovtFormVLineItems(record) {
    const earningRows = [
        { label: "Rate of wages payable: (a) Basic", amount: safeNum(record.grossWages) },
        { label: "Rate of wages payable: (b) D.A.", amount: safeNum(record.da) }
    ];
    const eExtras = [];
    const addNZ = (target, label, val) => {
        const v = safeNum(val);
        if (Math.abs(v) > 0.0001) target.push({ label, amount: v });
    };
    addNZ(eExtras, "HRA", record.hra);
    addNZ(eExtras, "Special Allowance", record.specialAllowance);
    addNZ(eExtras, "Bonus", record.bonus);
    addNZ(eExtras, "Leave With Wages", record.leaveWithWages);
    addNZ(eExtras, "Holiday Wages", record.holidayWages);
    addNZ(eExtras, "Other Earnings", record.otherEarnings);
    addNZ(eExtras, "Room Rent", record.roomRent);
    if (Array.isArray(record.additionalEarnings)) {
        record.additionalEarnings.forEach((item, i) => {
            if (!item) return;
            const v = safeNum(item.amount);
            if (Math.abs(v) > 0.0001) {
                const label = hasText(item.name) ? safeText(item.name).trim() : `Extra Earning ${i + 1}`;
                eExtras.push({ label, amount: v });
            }
        });
    }
    if (safeNum(record.adjustmentPreviousMonth) < -0.001) {
        eExtras.push({ label: "Prev. Month Adjustment (-)", amount: safeNum(record.adjustmentPreviousMonth) });
    }
    if (!eExtras.length) {
        earningRows.push({ label: "Rate of wages payable: (c) other allowances", amount: 0 });
    } else {
        eExtras.forEach((ex, i) => {
            earningRows.push({ label: `Rate of wages payable: (${formatSubItemLetter(2 + i)}) ${ex.label}`, amount: ex.amount });
        });
    }

    const deductionRows = [
        { label: "Total deductions : (a) PF", amount: safeNum(record.pf) },
        { label: "Total deductions : (b) ESI", amount: safeNum(record.esic) }
    ];
    const dExtras = [];
    addNZ(dExtras, "PT", record.pt);
    addNZ(dExtras, "Advance", record.advance);
    addNZ(dExtras, "1st Wages", record.firstWages);
    addNZ(dExtras, "2nd Wages", record.secondWages);
    if (Array.isArray(record.additionalDeductions)) {
        record.additionalDeductions.forEach((item, i) => {
            if (!item) return;
            const v = safeNum(item.amount);
            if (Math.abs(v) > 0.0001) {
                const label = hasText(item.name) ? safeText(item.name).trim() : `Extra Deduction ${i + 1}`;
                dExtras.push({ label, amount: v });
            }
        });
    }
    if (!dExtras.length) {
        deductionRows.push({ label: "Total deductions : (c) Others (Tax/Adv/Fine/Loss)", amount: 0 });
    } else {
        dExtras.forEach((ex, i) => {
            deductionRows.push({ label: `Total deductions : (${formatSubItemLetter(2 + i)}) ${ex.label}`, amount: ex.amount });
        });
    }

    const overtimeWages = safeNum(record.otDoubleAmount);
    const eSum = overtimeWages + earningRows.reduce((s, r) => s + r.amount, 0);
    const dSum = deductionRows.reduce((s, r) => s + r.amount, 0);
    const grossWagesPayable = (record.totalEarnings !== undefined && record.totalEarnings !== null)
        ? safeNum(record.totalEarnings) : eSum;
    const totalDeductions = (record.totalDeductions !== undefined && record.totalDeductions !== null)
        ? safeNum(record.totalDeductions) : dSum;
    const netWagesPaid = (record.netPayable !== undefined && record.netPayable !== null)
        ? safeNum(record.netPayable) : (grossWagesPayable - totalDeductions);

    return { earningRows, deductionRows, overtimeWages, grossWagesPayable, totalDeductions, netWagesPaid };
}

export function buildGovtFormVPdf(record, company) {
    const JsPDF = requireJsPdf();
    const doc = new JsPDF({ orientation: "portrait", unit: "pt", format: [PAGE_WIDTH, PAGE_HEIGHT] });

    const MARGIN_H = 30;
    const MARGIN_TOP = 64;
    const MARGIN_BOTTOM = 42;
    const CELL_PAD_H = 4;
    const CELL_PAD_V = 4;
    const SPACER = 14;
    const TOTAL_W = PAGE_WIDTH - 2 * MARGIN_H;
    const COL_A_W = TOTAL_W * 12 / 88;
    const COL_B_W = TOTAL_W * 26 / 88;
    const COL_C_W = TOTAL_W * 22 / 88;
    const COL_D_W = TOTAL_W * 28 / 88;
    const COL_A_X = MARGIN_H;
    const COL_B_X = COL_A_X + COL_A_W;
    const COL_C_X = COL_B_X + COL_B_W;
    const COL_D_X = COL_C_X + COL_C_W;

    const NAVY = [31, 78, 120];
    const SUBTITLE = [51, 51, 51];
    const HIGHLIGHT = [233, 237, 244];
    const WHITE = [255, 255, 255];
    const BLACK = [0, 0, 0];

    const fontStyle = (bold, italic) => {
        if (bold && italic) return "bolditalic";
        if (bold) return "bold";
        if (italic) return "italic";
        return "normal";
    };

    const measureRow = (minH, cells) => {
        let maxH = 0;
        const wrapped = cells.map((c) => {
            doc.setFont("helvetica", fontStyle(c.bold, c.italic));
            doc.setFontSize(c.size);
            const lines = doc.splitTextToSize(safeText(c.text), Math.max(1, c.w - 2 * CELL_PAD_H));
            const lineH = c.size * 1.22;
            const h = lines.length * lineH;
            if (h > maxH) maxH = h;
            return { lines, lineH };
        });
        return { wrapped, rowH: Math.max(minH, maxH + 2 * CELL_PAD_V) };
    };

    const renderRow = (y, cells, measured) => {
        doc.setLineWidth(0.75);
        doc.setDrawColor(0, 0, 0);
        cells.forEach((c, i) => {
            if (c.bg) {
                doc.setFillColor(c.bg[0], c.bg[1], c.bg[2]);
                doc.rect(c.x, y, c.w, measured.rowH, "F");
            }
            if (c.border) {
                doc.rect(c.x, y, c.w, measured.rowH, "S");
            }
            const info = measured.wrapped[i];
            doc.setFont("helvetica", fontStyle(c.bold, c.italic));
            doc.setFontSize(c.size);
            doc.setTextColor(c.color[0], c.color[1], c.color[2]);

            const totalTextH = info.lines.length * info.lineH;
            const startY = y + (measured.rowH - totalTextH) / 2 + c.size * 0.85;
            info.lines.forEach((line, li) => {
                let tx = c.x + CELL_PAD_H;
                let align = "left";
                if (c.align === "center") { tx = c.x + c.w / 2; align = "center"; }
                else if (c.align === "right") { tx = c.x + c.w - CELL_PAD_H; align = "right"; }
                doc.text(line, tx, startY + li * info.lineH, { align });
            });
        });
        return y + measured.rowH;
    };

    const drawRow = (y, minH, cells) => renderRow(y, cells, measureRow(minH, cells));

    const drawTableHeader = (y) => drawRow(y, 24, [
        { x: COL_A_X, w: COL_A_W, text: "Sl. No.", size: 9.5, bold: true, italic: false, color: WHITE, bg: NAVY, align: "center", border: true },
        { x: COL_B_X, w: COL_B_W + COL_C_W, text: "Particulars (As per Form-V)", size: 9.5, bold: true, italic: false, color: WHITE, bg: NAVY, align: "center", border: true },
        { x: COL_D_X, w: COL_D_W, text: "Details / Amount (INR)", size: 9.5, bold: true, italic: false, color: WHITE, bg: NAVY, align: "center", border: true }
    ]);

    const formRow = (slNo, label, value, align, bold, bg) => ({
        minH: 21,
        cells: [
            { x: COL_A_X, w: COL_A_W, text: slNo, size: 10, bold: true, italic: false, color: BLACK, bg, align: "center", border: true },
            { x: COL_B_X, w: COL_B_W + COL_C_W, text: label, size: 9.5, bold, italic: false, color: BLACK, bg, align: "left", border: true },
            { x: COL_D_X, w: COL_D_W, text: value, size: 9.5, bold, italic: false, color: BLACK, bg, align, border: true }
        ]
    });

    const periodText = formatWagePeriod(record.month, record.year);
    const issueDate = formatDateOfIssue(record.month, record.year);
    const calc = buildGovtFormVLineItems(record);

    let y = MARGIN_TOP;

    // R01: FORM-V — WAGE SLIP (em-dash safe in Helvetica via WinAnsi)
    y = drawRow(y, 24, [
        { x: COL_A_X, w: TOTAL_W, text: "FORM-V \u2014 WAGE SLIP", size: 13, bold: true, italic: false, color: NAVY, bg: null, align: "center", border: false }
    ]);

    // R02: Subtitle
    y = drawRow(y, 18, [
        { x: COL_A_X, w: TOTAL_W, text: "[See rule 43 of the Code on Wages (Chhattisgarh) Rules, 2026]", size: 10, bold: false, italic: true, color: SUBTITLE, bg: null, align: "center", border: false }
    ]);

    y += SPACER;

    // R04: Establishment | Period
    y = drawRow(y, 22, [
        { x: COL_A_X, w: COL_A_W, text: "Name of the Establishment:", size: 8.5, bold: true, italic: false, color: BLACK, bg: null, align: "left", border: true },
        { x: COL_B_X, w: COL_B_W, text: safeText(company.companyName), size: 9.5, bold: false, italic: false, color: BLACK, bg: null, align: "left", border: true },
        { x: COL_C_X, w: COL_C_W, text: "Period:", size: 10, bold: true, italic: false, color: BLACK, bg: null, align: "left", border: true },
        { x: COL_D_X, w: COL_D_W, text: periodText, size: 9.5, bold: false, italic: false, color: BLACK, bg: null, align: "left", border: true }
    ]);

    // R05: Address
    y = drawRow(y, 22, [
        { x: COL_A_X, w: COL_A_W, text: "Address:", size: 10, bold: true, italic: false, color: BLACK, bg: null, align: "left", border: true },
        { x: COL_B_X, w: COL_B_W + COL_C_W + COL_D_W, text: stripPrefix(company.address, "Address:"), size: 9.5, bold: false, italic: false, color: BLACK, bg: null, align: "left", border: true }
    ]);

    y += SPACER;
    y = drawTableHeader(y);

    const bodyRows = [
        formRow("1.", "Name of employee :", safeText(record.workerName), "left", false, null),
        formRow("2.", "Father's/Mother's/Spouse name:", safeText(record.fatherSpouseName), "left", false, null),
        formRow("3.", "Designation :", safeText(record.designation), "left", false, null),
        formRow("4.", "UAN:", safeText(record.uanPf), "left", false, null),
        formRow("5.", "Bank Account No.:", safeText(record.bankAccount), "left", false, null),
        formRow("6.", "Wage period:", periodText, "left", false, null)
    ];
    calc.earningRows.forEach((item, i) => {
        bodyRows.push(formRow(i === 0 ? "7." : "", item.label, formatAmountGrouped(item.amount), "right", false, null));
    });
    bodyRows.push(formRow("8.", "Total attendance/unit of work done:", formatSimple(record.presentDays), "left", false, null));
    bodyRows.push(formRow("9.", "Overtime wages:", formatAmountGrouped(calc.overtimeWages), "right", false, null));
    bodyRows.push(formRow("10.", "Gross wages payable :", formatAmountGrouped(calc.grossWagesPayable), "right", true, HIGHLIGHT));
    calc.deductionRows.forEach((item, i) => {
        bodyRows.push(formRow(i === 0 ? "11." : "", item.label, formatAmountGrouped(item.amount), "right", false, null));
    });
    bodyRows.push(formRow("12.", "Net wages paid:", formatAmountGrouped(calc.netWagesPaid), "right", true, HIGHLIGHT));

    for (const row of bodyRows) {
        const measured = measureRow(row.minH, row.cells);
        if (y + measured.rowH > PAGE_HEIGHT - MARGIN_BOTTOM) {
            doc.addPage([PAGE_WIDTH, PAGE_HEIGHT], "portrait");
            y = drawTableHeader(MARGIN_TOP);
        }
        y = renderRow(y, row.cells, measured);
    }

    const footerCells = [
        { x: COL_A_X, w: COL_A_W, text: "Date of issue:", size: 9.5, bold: true, italic: false, color: BLACK, bg: null, align: "left", border: false },
        { x: COL_B_X, w: COL_B_W, text: issueDate, size: 9.5, bold: false, italic: false, color: BLACK, bg: null, align: "left", border: false },
        { x: COL_C_X, w: COL_C_W + COL_D_W, text: "Employer/Pay-in-charge signature", size: 10, bold: true, italic: false, color: BLACK, bg: null, align: "right", border: false }
    ];
    const noteCells = [
        { x: COL_A_X, w: TOTAL_W, text: "* This is a system generated document and does not require a physical signature.", size: 9, bold: false, italic: true, color: SUBTITLE, bg: null, align: "center", border: false }
    ];
    const fm = measureRow(26, footerCells);
    const nm = measureRow(18, noteCells);
    const noteGap = 6;

    if (y + SPACER + fm.rowH + noteGap + nm.rowH > PAGE_HEIGHT - MARGIN_BOTTOM) {
        doc.addPage([PAGE_WIDTH, PAGE_HEIGHT], "portrait");
        y = MARGIN_TOP;
    } else {
        y += SPACER;
    }
    y = renderRow(y, footerCells, fm);
    renderRow(y + noteGap, noteCells, nm);

    return doc;
}

export function generatePayslipPdfDoc(record, isGovt, company) {
    return isGovt ? buildGovtFormVPdf(record, company) : buildNormalPayrollPdf(record, company);
}

export function downloadPayslipPdfFile(record, isGovt, company) {
    const doc = generatePayslipPdfDoc(record, isGovt, company);
    const fileName = getPayslipFileName(record, isGovt);
    doc.save(fileName);
    return fileName;
}

export function openPayslipPdfInTab(record, isGovt, company) {
    const doc = generatePayslipPdfDoc(record, isGovt, company);
    const fileName = getPayslipFileName(record, isGovt);
    const blob = doc.output("blob");
    const blobUrl = URL.createObjectURL(blob);
    const opened = window.open(blobUrl, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    if (!opened) {
        // Fallback when mobile popup blockers stop new-tab open: download directly.
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return { fileName, opened: false };
    }
    return { fileName, opened: true };
}
