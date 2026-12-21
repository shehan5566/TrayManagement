const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const PDFDocument = require('pdfkit');
const dns = require('dns');

// Force IPv4 first for DNS lookup to prevent ENETUNREACH on platforms without IPv6 routing
if (dns.setDefaultResultOrder) {
    dns.setDefaultResultOrder('ipv4first');
}

class EmailService {
    getTransporter(port = 465, secure = true) {
        const user = process.env.EMAIL_USER || 'nelnatray@gmail.com';
        const pass = (process.env.EMAIL_PASS || 'tcqekxmxfywsbrod').replace(/\s+/g, '');
        return nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: port,
            secure: secure,
            family: 4, // Force IPv4 socket connection to prevent ENETUNREACH on IPv6
            connectionTimeout: 10000, // 10s connection timeout
            greetingTimeout: 8000,
            socketTimeout: 15000,
            auth: { user, pass }
        });
    }

    async sendMailWithFallback(mailOptions) {
        let lastErr = null;
        // Try Port 465 (Direct SSL) first
        try {
            console.log('[EMAIL] Attempting SMTP delivery via Port 465 (SSL)...');
            const transporter465 = this.getTransporter(465, true);
            const info = await transporter465.sendMail(mailOptions);
            return info;
        } catch (err465) {
            console.warn(`[EMAIL] Port 465 attempt failed: ${err465.message}. Falling back to Port 587...`);
            lastErr = err465;
        }

        // Fallback: Try Port 587 (STARTTLS)
        try {
            console.log('[EMAIL] Attempting SMTP delivery via Port 587 (STARTTLS)...');
            const transporter587 = this.getTransporter(587, false);
            const info = await transporter587.sendMail(mailOptions);
            return info;
        } catch (err587) {
            console.error(`[EMAIL] Port 587 fallback also failed: ${err587.message}`);
            throw new Error(`SMTP delivery failed on both ports 465 & 587. (465: ${lastErr ? lastErr.message : 'failed'}, 587: ${err587.message})`);
        }
    }

    async generateCustomerBalanceSummaryPDF(customerBalances, companyName, startYmd, endYmd) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument({
                    size: 'A4',
                    layout: 'landscape',
                    margin: 28,
                    bufferPages: true
                });

                const chunks = [];
                doc.on('data', chunk => chunks.push(chunk));
                doc.on('end', () => resolve(Buffer.concat(chunks)));
                doc.on('error', err => reject(err));

                const startX = 28;
                const pageWidth = doc.page.width - 56; // ~785.89pt
                const pageBottom = doc.page.height - 32;

                const cols = [
                    { header: 'Customer Name', width: 148, align: 'left', boldBody: true },
                    { header: 'Phone', width: 68, align: 'left', boldBody: false },
                    { header: 'Opening\nBalance', width: 50, align: 'right', boldBody: false },
                    { header: 'Total Issued\n(Out)', width: 54, align: 'right', boldBody: false },
                    { header: 'Total Returned\n(In)', width: 56, align: 'right', boldBody: false },
                    { header: 'Closing\nBalance', width: 52, align: 'right', boldBody: true },
                    { header: 'Initial Deposit\n(Rs.)', width: 72, align: 'right', boldBody: false },
                    { header: 'Deposit Coll.\n(Rs.)', width: 68, align: 'right', boldBody: false },
                    { header: 'Deposit Ref.\n(Rs.)', width: 68, align: 'right', boldBody: false },
                    { header: 'Refundable\nOutst. (Rs.)', width: 75, align: 'right', boldBody: false },
                    { header: 'Pending Dep.\n(Rs.)', width: 74, align: 'right', boldBody: false }
                ];

                // Report Header with Official Letterhead & Logo (Page 1)
                const logoPath = path.join(__dirname, 'public', 'images', 'logo.png');
                if (fs.existsSync(logoPath)) {
                    try {
                        doc.image(logoPath, startX + 8, 18, { fit: [66, 52], align: 'center', valign: 'center' });
                    } catch (logoErr) {
                        console.warn('[PDF] Could not embed Nelna logo:', logoErr.message);
                    }
                }

                doc.font('Helvetica-Bold').fontSize(15).fillColor('#1b5e20')
                    .text((companyName || 'NELNA AGRI DEVELOPMENT (PVT) LTD').toUpperCase(), startX, 22, { width: pageWidth, align: 'center' });
                doc.font('Helvetica').fontSize(8.5).fillColor('#475569')
                    .text('No. 558, Avissawella Road, Ihala Bomiriya, Kaduwela | Tel: 0112054212 | 0761391535', startX, 41, { width: pageWidth, align: 'center' });
                doc.font('Helvetica').fontSize(8).fillColor('#64748b')
                    .text('Tray Management System - Official Report', startX, 54, { width: pageWidth, align: 'center' });

                doc.moveTo(startX, 72).lineTo(startX + pageWidth, 72).lineWidth(1.5).strokeColor('#1b5e20').stroke();

                doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a')
                    .text(`Customer Tray Balance Summary (${startYmd} to ${endYmd})`, startX, 80, { width: pageWidth, align: 'center' });

                const generatedStr = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Colombo' });
                doc.font('Helvetica').fontSize(8).fillColor('#64748b')
                    .text(`Generated on: ${generatedStr}`, startX, 96, { width: pageWidth, align: 'center' });

                let y = 112;
                const headerHeight = 26;

                const drawTableHeader = (currY) => {
                    let x = startX;
                    cols.forEach(col => {
                        doc.rect(x, currY, col.width, headerHeight).fillAndStroke('#1b5e20', '#cbd5e1');
                        doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#ffffff')
                            .text(col.header, x + 4, currY + 4, { width: col.width - 8, align: col.align });
                        x += col.width;
                    });
                    return currY + headerHeight;
                };

                y = drawTableHeader(y);

                let totalInitial = 0;
                let totalOut = 0;
                let totalIn = 0;
                let totalCurrent = 0;
                let totalInitialDep = 0;
                let totalDepColl = 0;
                let totalDepRef = 0;
                let totalDepOut = 0;
                let totalPendingDep = 0;

                customerBalances.forEach((cb, idx) => {
                    totalInitial += (cb.initialBalance || 0);
                    totalOut += (cb.totalOut || 0);
                    totalIn += (cb.totalIn || 0);
                    totalCurrent += (cb.currentBalance || 0);
                    totalInitialDep += (cb.initialDeposit || 0);
                    totalDepColl += (cb.depositCollected || 0);
                    totalDepRef += (cb.depositRefunded || 0);
                    totalDepOut += (cb.depositOutstanding || 0);
                    totalPendingDep += (cb.pendingDeposit || 0);

                    const rowValues = [
                        cb.name || '-',
                        cb.phone || '-',
                        String(cb.initialBalance || 0),
                        String(cb.totalOut || 0),
                        String(cb.totalIn || 0),
                        String(cb.currentBalance || 0),
                        (cb.initialDeposit || 0).toLocaleString('en-LK', { minimumFractionDigits: 2 }),
                        (cb.depositCollected || 0).toLocaleString(),
                        (cb.depositRefunded || 0).toLocaleString(),
                        (cb.depositOutstanding || 0).toLocaleString(),
                        (cb.pendingDeposit || 0).toLocaleString()
                    ];

                    doc.font('Helvetica-Bold').fontSize(8);
                    const nameHeight = doc.heightOfString(rowValues[0], { width: cols[0].width - 8 });
                    const rowHeight = Math.max(18, nameHeight + 8);

                    if (y + rowHeight > pageBottom) {
                        doc.addPage({ size: 'A4', layout: 'landscape', margin: 28 });
                        y = 28;
                        y = drawTableHeader(y);
                    }

                    const fillBg = idx % 2 === 1 ? '#f8fafc' : '#ffffff';
                    let x = startX;
                    cols.forEach((col, cIdx) => {
                        doc.rect(x, y, col.width, rowHeight).fillAndStroke(fillBg, '#cbd5e1');
                        doc.font(col.boldBody ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor('#000000')
                            .text(rowValues[cIdx], x + 4, y + 5, { width: col.width - 8, align: col.align });
                        x += col.width;
                    });
                    y += rowHeight;
                });

                // Final Page Only: OUTSTANDING TRAY BALANCE footer row
                const footerHeight = 22;
                if (y + footerHeight > pageBottom) {
                    doc.addPage({ size: 'A4', layout: 'landscape', margin: 28 });
                    y = 28;
                    y = drawTableHeader(y);
                }

                const labelSpanWidth = cols[0].width + cols[1].width;
                doc.rect(startX, y, labelSpanWidth, footerHeight).fillAndStroke('#f8fafc', '#cbd5e1');
                doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#000000')
                    .text('OUTSTANDING TRAY BALANCE:', startX + 4, y + 6, { width: labelSpanWidth - 8, align: 'right' });

                const footerValues = [
                    String(totalInitial),
                    String(totalOut),
                    String(totalIn),
                    String(totalCurrent),
                    totalInitialDep.toLocaleString('en-LK', { minimumFractionDigits: 2 }),
                    totalDepColl.toLocaleString(),
                    totalDepRef.toLocaleString(),
                    totalDepOut.toLocaleString(),
                    totalPendingDep.toLocaleString()
                ];

                let fx = startX + labelSpanWidth;
                footerValues.forEach((val, fIdx) => {
                    const col = cols[fIdx + 2];
                    doc.rect(fx, y, col.width, footerHeight).fillAndStroke('#f8fafc', '#cbd5e1');
                    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#000000')
                        .text(val, fx + 4, y + 6, { width: col.width - 8, align: 'right' });
                    fx += col.width;
                });

                doc.end();
            } catch (err) {
                reject(err);
            }
        });
    }

    async sendWeeklyReport(backupResult, overrideEmails = null, customStartDate = null, customEndDate = null) {
        try {
            let dbEmails = null;
            let companyName = 'NELNA AGRI DEVELOPMENT (PVT) LTD';
            let netTrayBalance = 0;
            let depositPerTray = 2000;
            try {
                const SystemSettingModel = mongoose.model('SystemSetting');
                const setting = await SystemSettingModel.findById('global_config');
                if (setting) {
                    if (setting.emailReceiver) dbEmails = setting.emailReceiver;
                    if (setting.companyName) companyName = setting.companyName;
                    if (setting.netTrayBalance !== undefined) netTrayBalance = setting.netTrayBalance;
                    if (setting.depositPerTray) depositPerTray = Number(setting.depositPerTray) || 2000;
                }
            } catch (sysErr) {
                console.error('[EMAIL] Could not read SystemSetting:', sysErr);
            }

            const emailUser = process.env.EMAIL_USER || 'nelnatray@gmail.com';
            const emailPass = (process.env.EMAIL_PASS || 'tcqekxmxfywsbrod').replace(/\s+/g, '');
            const receiver = (overrideEmails && overrideEmails.trim()) || dbEmails || process.env.REPORT_RECEIVER || 'shehand@nelna.lk';

            if (!emailUser || !emailPass || !receiver) {
                console.log('[EMAIL] Skipping report: Email credentials or receiver not configured');
                return false;
            }

            console.log('[EMAIL] Generating comprehensive executive summary report...');

            // Get models
            const TransactionModel = mongoose.model('Transaction');
            const CustomerModel = mongoose.model('Customer');
            const LocationModel = mongoose.model('Location');
            const DamageLogModel = mongoose.model('DamageLog');

            // Calculate date range
            let endDate = new Date();
            let startDate = new Date();
            startDate.setDate(startDate.getDate() - 7);
            
            let isCustomDate = false;
            if (customStartDate) {
                startDate = new Date(customStartDate);
                startDate.setHours(0, 0, 0, 0);
                isCustomDate = true;
            }
            if (customEndDate) {
                endDate = new Date(customEndDate);
                endDate.setHours(23, 59, 59, 999);
                isCustomDate = true;
            }

            // Format dates to YYYY-MM-DDTHH:mm string format to match DB string format
            const formatStringDate = (d) => {
                const pad = (n) => n < 10 ? '0' + n : n;
                return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
            };
            const startDateStr = formatStringDate(startDate);
            const endDateStr = formatStringDate(endDate);

            // 1. Fetch transactions for the date range
            const recentTransactions = await TransactionModel.find({
                date: { $gte: startDateStr, $lte: endDateStr }
            }).lean();

            // 2. Fetch new customers added in period
            const newCustomers = await CustomerModel.find({
                createdAt: { $gte: startDate, $lte: endDate }
            }).lean();

            // 3. Fetch all branches / locations and their current stock
            const allLocations = await LocationModel.find({}).lean();
            allLocations.sort((a, b) => {
                const aId = String(a._id || a.id);
                const bId = String(b._id || b.id);
                const aIsHead = aId === 'main' || (a.name && (a.name.toUpperCase().includes('HEAD OFFICE') || a.name.toUpperCase().includes('KADUWELA')));
                const bIsHead = bId === 'main' || (b.name && (b.name.toUpperCase().includes('HEAD OFFICE') || b.name.toUpperCase().includes('KADUWELA')));
                if (aIsHead && !bIsHead) return -1;
                if (!aIsHead && bIsHead) return 1;
                return (a.name || '').localeCompare(b.name || '');
            });
            const totalBranchStock = allLocations.reduce((sum, l) => sum + (l.currentStock || 0), 0);

            // 4. Fetch damaged / lost tray logs
            const recentDamages = await DamageLogModel.find({
                date: { $gte: startDate, $lte: endDate }
            }).lean();
            const totalDamagedInPeriod = recentDamages.reduce((sum, d) => sum + (d.qty || 0), 0);

            const allDamages = await DamageLogModel.find({}).lean();
            const totalDamagedAllTime = allDamages.reduce((sum, d) => sum + (d.qty || 0), 0);

            // Helper to format receipt no as RExxxx
            const formatReceiptNo = (no) => no ? 'RE' + String(no).padStart(4, '0') : '-';

            // Calculate stats and prepare Excel data
            let traysOut = 0;
            let traysIn = 0;
            let totalDepositCollected = 0;
            
            const excelDataTransactions = recentTransactions.map(tx => {
                let traysIssued = 0;
                let traysReturned = 0;
                let depositCollected = 0;
                let refunded = 0;

                if (tx.type === 'OUT') {
                    traysOut += tx.count;
                    totalDepositCollected += (tx.totalDeposit || 0);
                    traysIssued = tx.count;
                    depositCollected = (tx.totalDeposit || 0);
                } else if (tx.type === 'IN') {
                    traysIn += tx.count;
                    totalDepositCollected -= (tx.totalDeposit || 0);
                    traysReturned = tx.count;
                    refunded = (tx.totalDeposit || 0);
                }
                
                return {
                    'Date': tx.date ? tx.date.split('T')[0] : '-',
                    'Time': tx.date ? tx.date.split('T')[1] : '-',
                    'Customer Name': tx.customerName || 'Unknown',
                    'Trays Issued (OUT)': traysIssued,
                    'Trays Returned (IN)': traysReturned,
                    'Deposit Collected (Rs)': depositCollected,
                    'Refunded Amount (Rs)': refunded,
                    'Receipt No': formatReceiptNo(tx.receiptNo),
                    'Remarks': tx.remarks || tx.note || ''
                };
            });

            // Net balance for the period (Trays Issued vs Returned)
            const netTrayDifference = traysOut - traysIn;

            // Generate Excel buffer fallback if empty
            let excelBuffer = null;
            if (excelDataTransactions.length === 0) {
                excelDataTransactions.push({
                    'Date': '-', 'Time': '-', 'Customer Name': '-',
                    'Trays Issued (OUT)': '-', 'Trays Returned (IN)': '-',
                    'Deposit Collected (Rs)': '-', 'Refunded Amount (Rs)': '-',
                    'Receipt No': '-', 'Remarks': 'No transactions in this period'
                });
            }
            
            // 5. Get Customer Balances, Deposit Totals, Operational Totals and Top 10 Outstanding Customers
            const { Customer, StockTransferModel, LorryTripModel } = require('./db');
            const [allCustomers, aggregatedBalances, allTransfers, allTrips, txTotalsAgg] = await Promise.all([
                CustomerModel.find({}).lean(),
                Customer.getAggregatedCustomerBalances(null, null, null),
                StockTransferModel.find({ isDeleted: { $ne: true } }, 'dispatchedQty receivedQty status').lean(),
                LorryTripModel.find({ isDeleted: { $ne: true } }, 'loadedQty actualUnloadedQty status').lean(),
                TransactionModel.aggregate([
                    { $match: { isDeleted: { $ne: true } } },
                    { $group: { _id: "$type", total: { $sum: "$count" } } }
                ])
            ]);

            let totalTransferQty = 0;
            let totalGRNQty = 0;
            allTransfers.forEach(t => {
                totalTransferQty += (t.dispatchedQty || 0);
                if (t.status === 'ACCEPTED') totalGRNQty += (t.receivedQty || 0);
            });

            let totalTraysIssuedAll = 0;
            let totalTraysReturnedAll = 0;
            txTotalsAgg.forEach(row => {
                if (row._id === 'OUT') totalTraysIssuedAll = row.total || 0;
                if (row._id === 'IN') totalTraysReturnedAll = row.total || 0;
            });

            let totalLoadingQty = 0;
            let totalUnloadingQty = 0;
            allTrips.forEach(tr => {
                if (tr.status !== 'CANCELLED') totalLoadingQty += (tr.loadedQty || 0);
                if (tr.status === 'COMPLETED') totalUnloadingQty += (tr.actualUnloadedQty || 0);
            });
            
            const lastTxPerCustomer = await TransactionModel.aggregate([
                { $sort: { date: -1 } },
                { $group: { _id: "$customerId", lastReceiptNo: { $first: "$receiptNo" } } }
            ]);
            const lastReceiptMap = {};
            lastTxPerCustomer.forEach(tx => {
                lastReceiptMap[tx._id] = tx.lastReceiptNo;
            });

            const balanceStatsMap = {};
            let totalDepositBalance = 0;
            let totalPendingDepositBalance = 0;
            aggregatedBalances.forEach(cb => {
                balanceStatsMap[String(cb.id)] = cb;
                totalDepositBalance += (cb.depositOutstanding || 0);
                totalPendingDepositBalance += (cb.pendingDeposit || 0);
            });

            let totalOutstandingTrays = 0;
            const excelDataCustomers = allCustomers.map(c => {
                totalOutstandingTrays += (c.currentBalance || 0);
                const joinDate = c._id ? new Date(parseInt(c._id)).toLocaleDateString() : '-';
                return {
                    'Customer Name': c.name,
                    'Phone': c.phone || '-',
                    'Address/Route': c.address || '-',
                    'Outstanding Trays Balance': c.currentBalance || 0,
                    'Last Receipt No': formatReceiptNo(lastReceiptMap[c._id]),
                    'Joined Date': joinDate
                };
            });

            // Top 10 Customers with highest outstanding trays (with Pending Deposit)
            const topOutstandingCustomers = [...allCustomers]
                .filter(c => (c.currentBalance || 0) > 0)
                .map(c => ({
                    ...c,
                    pendingDeposit: (balanceStatsMap[String(c._id)] && balanceStatsMap[String(c._id)].pendingDeposit) || 0
                }))
                .sort((a, b) => (b.currentBalance || 0) - (a.currentBalance || 0))
                .slice(0, 10);

            // 6. Generate Customer Tray Balance Summary PDF
            const startYmd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(startDate);
            const endYmd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(endDate);
            const periodCustomerBalances = await Customer.getAggregatedCustomerBalances(startYmd, endYmd, null);
            const customerBalancePdfBuffer = await this.generateCustomerBalanceSummaryPDF(periodCustomerBalances, companyName, startYmd, endYmd);
            const pdfFilename = `Customer_Tray_Balance_Summary_${startYmd}_to_${endYmd}.pdf`;

            // Calculate Dashboard-aligned Total Branch Stock (Warehouse + Customer Balance), Shortage & Pie Chart
            let totalAllBranchStock = 0;
            allLocations.forEach(loc => {
                const locId = String(loc._id || loc.id);
                const branchCustBalance = allCustomers
                    .filter(c => String(c.locationId || 'main') === locId)
                    .reduce((sum, c) => sum + (c.currentBalance || 0), 0);
                loc.customerBalance = branchCustBalance;
                loc.totalBranchStock = (loc.currentStock || 0) + branchCustBalance;
                totalAllBranchStock += loc.totalBranchStock;
            });

            const totalShortage = Math.max(0, netTrayBalance - totalAllBranchStock - totalDamagedAllTime);

            const pieColors = ['#174e3e', '#ffc300', '#2c6e49', '#f59e0b', '#0f3025', '#10b981', '#d97706', '#38b000'];
            const chartConfig = {
                type: 'doughnut',
                data: {
                    labels: allLocations.map(l => l.name),
                    datasets: [{
                        data: allLocations.map(l => l.totalBranchStock || 0),
                        backgroundColor: allLocations.map((_, i) => pieColors[i % pieColors.length]),
                        borderWidth: 2,
                        borderColor: '#ffffff'
                    }]
                },
                options: {
                    cutoutPercentage: 62,
                    legend: {
                        display: true,
                        position: 'bottom',
                        labels: {
                            fontSize: 10,
                            boxWidth: 10,
                            padding: 8
                        }
                    }
                }
            };
            const branchStockChartUrl = 'https://quickchart.io/chart?w=300&h=290&bkg=white&c=' + encodeURIComponent(JSON.stringify(chartConfig));

            let chartPngBuffer = null;
            try {
                const chartResp = await fetch(branchStockChartUrl);
                if (chartResp.ok) {
                    chartPngBuffer = Buffer.from(await chartResp.arrayBuffer());
                }
            } catch (chartErr) {
                console.warn('[EMAIL] Could not pre-fetch pie chart PNG:', chartErr.message);
            }
            const chartImgSrc = chartPngBuffer ? 'cid:branchStockChart' : branchStockChartUrl;

            const branchSummaryListRowsHtml = allLocations.map((loc, idx) => `
                <tr style="border-bottom: 1px solid #f1f5f9; background: ${idx % 2 === 0 ? '#ffffff' : '#f8fafc'};">
                    <td style="padding: 8px 12px; font-weight: 600; color: #1f2937; font-size: 12.5px;">${loc.name}</td>
                    <td style="padding: 8px 12px; text-align: right; font-weight: 700; color: #174e3e; font-size: 13px;">${(loc.totalBranchStock || 0).toLocaleString()}</td>
                </tr>
            `).join('');

            // Build HTML Email
            const branchRowsHtml = allLocations.map((loc, idx) => `
                <tr style="border-bottom: 1px solid #e5e7eb; background: ${idx % 2 === 0 ? '#ffffff' : '#f9fafb'};">
                    <td style="padding: 9px 12px; font-weight: 600; color: #1f2937;">${loc.name} ${loc.code ? `<span style="color:#6b7280; font-size:11px;">(${loc.code})</span>` : ''}</td>
                    <td style="padding: 9px 12px; text-align: right; font-weight: 700; color: #174e3e; font-size: 14px;">${(loc.currentStock || 0).toLocaleString()} Trays</td>
                </tr>
            `).join('');

            const topCustomerRowsHtml = topOutstandingCustomers.length > 0 ? topOutstandingCustomers.map((c, idx) => `
                <tr style="border-bottom: 1px solid #e5e7eb; background: ${idx % 2 === 0 ? '#ffffff' : '#f9fafb'};">
                    <td style="padding: 9px 12px; text-align: center; color: #6b7280; font-weight: 700;">#${idx + 1}</td>
                    <td style="padding: 9px 12px; font-weight: 600; color: #1f2937;">${c.name}</td>
                    <td style="padding: 9px 12px; color: #4b5563; font-size: 12.5px;">${c.phone || '-'}</td>
                    <td style="padding: 9px 12px; text-align: right; font-weight: 700; color: #dc2626; font-size: 13.5px;">${(c.currentBalance || 0).toLocaleString()} Trays</td>
                    <td style="padding: 9px 12px; text-align: right; font-weight: 700; color: #b45309; font-size: 13px;">Rs. ${(c.pendingDeposit || 0).toLocaleString('en-LK', { minimumFractionDigits: 2 })}</td>
                </tr>
            `).join('') : `
                <tr>
                    <td colspan="5" style="text-align: center; padding: 18px; color: #9ca3af;">No customers currently hold pending trays.</td>
                </tr>
            `;

            const htmlContent = `
                <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 680px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; background: #ffffff; color: #1f2937; line-height: 1.5;">
                    
                    <!-- Header -->
                    <div style="background-color: #107c41; color: #ffffff; padding: 22px 20px; text-align: center;">
                        <h2 style="margin: 0; font-size: 24px; font-weight: 800; letter-spacing: 0.5px; color: #ffffff;">
                            Nelna Tray System
                        </h2>
                        <p style="margin: 6px 0 0 0; font-size: 14px; color: #ffffff; opacity: 0.95; font-weight: 500;">
                            ${isCustomDate ? 'Summary Report' : 'Weekly Summary Report'}
                        </p>
                        <div style="margin-top: 8px; display: inline-block; background: rgba(0, 0, 0, 0.15); padding: 3px 12px; border-radius: 14px; font-size: 12px; color: #ffffff; font-weight: 600;">
                            ${startDate.toLocaleDateString('en-GB')} to ${endDate.toLocaleDateString('en-GB')}
                        </div>
                    </div>
                    
                    <div style="padding: 24px;">

                        <!-- Dashboard Inventory Overview & Branch Stock Allocation Pie Chart -->
                        <h3 style="margin: 0 0 12px 0; font-size: 15px; font-weight: 700; color: #111827; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 2px solid #174e3e; padding-bottom: 6px;">
                            Company Tray Balance & Branch Stock Allocation
                        </h3>

                        <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
                            <tr>
                                <!-- Left: Dashboard Branch Stocks List -->
                                <td style="width: 52%; vertical-align: top; padding-right: 10px;">
                                    <table style="width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #ffffff;">
                                        <tr style="background: #174e3e;">
                                            <td style="padding: 10px 12px; font-weight: 800; color: #ffffff; font-size: 12.5px; letter-spacing: 0.3px;">NET TRAY BALANCE</td>
                                            <td style="padding: 10px 12px; text-align: right; font-weight: 800; color: #ffffff; font-size: 13.5px;">${netTrayBalance.toLocaleString()}</td>
                                        </tr>
                                        ${branchSummaryListRowsHtml}
                                        <tr style="border-top: 1px solid #fee2e2; background: #fef2f2;">
                                            <td style="padding: 9px 12px; font-weight: 700; color: #dc2626; font-size: 12.5px;">STOCK SHORTAGE</td>
                                            <td style="padding: 9px 12px; text-align: right; font-weight: 700; color: #dc2626; font-size: 13px;">${totalShortage.toLocaleString()}</td>
                                        </tr>
                                        <tr style="border-top: 1px solid #fef3c7; background: #fffbeb;">
                                            <td style="padding: 9px 12px; font-weight: 700; color: #d97706; font-size: 12.5px;">DAMAGES</td>
                                            <td style="padding: 9px 12px; text-align: right; font-weight: 700; color: #d97706; font-size: 13px;">${totalDamagedAllTime.toLocaleString()}</td>
                                        </tr>
                                    </table>
                                </td>

                                <!-- Right: Branch Stock Allocation Pie Chart -->
                                <td style="width: 48%; vertical-align: top; padding-left: 8px;">
                                    <div style="border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px; background: #ffffff; text-align: center;">
                                        <div style="font-size: 13px; font-weight: 700; color: #174e3e; margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1px solid #f1f5f9;">
                                            Branch Stock Allocation
                                        </div>
                                        <img src="${chartImgSrc}" alt="Branch Stock Allocation" width="275" style="max-width: 100%; height: auto; display: block; margin: 0 auto;" />
                                    </div>
                                </td>
                            </tr>
                        </table>

                        <!-- Customer Totals Summary Above Top 10 Table -->
                        <table style="width: 100%; border-collapse: separate; border-spacing: 8px 0; margin: 22px -8px 14px -8px;">
                            <tr>
                                <td style="width: 33.33%; background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 10px 12px; text-align: center;">
                                    <div style="font-size: 11px; font-weight: 700; color: #991b1b; text-transform: uppercase;">Total Customer Tray Balance</div>
                                    <div style="font-size: 16px; font-weight: 800; color: #dc2626; margin-top: 3px;">${totalOutstandingTrays.toLocaleString()} Trays</div>
                                </td>
                                <td style="width: 33.33%; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 10px 12px; text-align: center;">
                                    <div style="font-size: 11px; font-weight: 700; color: #166534; text-transform: uppercase;">Total Deposit Balance</div>
                                    <div style="font-size: 15px; font-weight: 800; color: #15803d; margin-top: 3px;">Rs. ${totalDepositBalance.toLocaleString('en-LK', { minimumFractionDigits: 2 })}</div>
                                    <div style="font-size: 11.5px; font-weight: 700; color: #166534; margin-top: 2px;">(${Math.round(totalDepositBalance / depositPerTray).toLocaleString()} Trays)</div>
                                </td>
                                <td style="width: 33.33%; background: #fffbeb; border: 1px solid #fde68a; border-radius: 8px; padding: 10px 12px; text-align: center;">
                                    <div style="font-size: 11px; font-weight: 700; color: #92400e; text-transform: uppercase;">Total Pending Deposit</div>
                                    <div style="font-size: 15px; font-weight: 800; color: #b45309; margin-top: 3px;">Rs. ${totalPendingDepositBalance.toLocaleString('en-LK', { minimumFractionDigits: 2 })}</div>
                                    <div style="font-size: 11.5px; font-weight: 700; color: #92400e; margin-top: 2px;">(${Math.round(totalPendingDepositBalance / depositPerTray).toLocaleString()} Trays)</div>
                                </td>
                            </tr>
                        </table>

                        <!-- Top 10 Outstanding Customers -->
                        <h3 style="margin: 12px 0 12px 0; font-size: 15px; font-weight: 700; color: #111827; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 2px solid #dc2626; padding-bottom: 6px;">
                            Top 10 Customers with Highest Outstanding Trays
                        </h3>

                        <table style="width: 100%; border-collapse: collapse; margin-bottom: 24px; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; font-size: 13px;">
                            <thead>
                                <tr style="background: #374151; color: #ffffff;">
                                    <th style="padding: 10px 12px; text-align: center; width: 40px;">#</th>
                                    <th style="padding: 10px 12px; text-align: left;">Customer Name</th>
                                    <th style="padding: 10px 12px; text-align: left;">Phone</th>
                                    <th style="padding: 10px 12px; text-align: right;">Pending Trays</th>
                                    <th style="padding: 10px 12px; text-align: right;">Pending Deposit (Rs.)</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${topCustomerRowsHtml}
                            </tbody>
                        </table>

                        <!-- Operational Movement Totals -->
                        <h3 style="margin: 22px 0 12px 0; font-size: 15px; font-weight: 700; color: #111827; text-transform: uppercase; letter-spacing: 0.5px; border-bottom: 2px solid #174e3e; padding-bottom: 6px;">
                            Operational Movement Summary
                        </h3>

                        <table style="width: 100%; border-collapse: separate; border-spacing: 8px; margin: 0 -8px 20px -8px;">
                            <tr>
                                <td style="width: 33.33%; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #174e3e; border-radius: 8px; padding: 10px 12px;">
                                    <div style="font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase;">Total Transfer Qty</div>
                                    <div style="font-size: 18px; font-weight: 800; color: #174e3e; margin-top: 4px;">${totalTransferQty.toLocaleString()} <span style="font-size: 11.5px; font-weight: 600;">Trays</span></div>
                                </td>
                                <td style="width: 33.33%; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #16a34a; border-radius: 8px; padding: 10px 12px;">
                                    <div style="font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase;">Total GRN Qty</div>
                                    <div style="font-size: 18px; font-weight: 800; color: #16a34a; margin-top: 4px;">${totalGRNQty.toLocaleString()} <span style="font-size: 11.5px; font-weight: 600;">Trays</span></div>
                                </td>
                                <td style="width: 33.33%; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #ea580c; border-radius: 8px; padding: 10px 12px;">
                                    <div style="font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase;">Total Trays Issued</div>
                                    <div style="font-size: 18px; font-weight: 800; color: #ea580c; margin-top: 4px;">${totalTraysIssuedAll.toLocaleString()} <span style="font-size: 11.5px; font-weight: 600;">Trays</span></div>
                                </td>
                            </tr>
                            <tr>
                                <td style="width: 33.33%; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #0d9488; border-radius: 8px; padding: 10px 12px;">
                                    <div style="font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase;">Total Trays Returned</div>
                                    <div style="font-size: 18px; font-weight: 800; color: #0d9488; margin-top: 4px;">${totalTraysReturnedAll.toLocaleString()} <span style="font-size: 11.5px; font-weight: 600;">Trays</span></div>
                                </td>
                                <td style="width: 33.33%; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #2563eb; border-radius: 8px; padding: 10px 12px;">
                                    <div style="font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase;">Loading QTY</div>
                                    <div style="font-size: 18px; font-weight: 800; color: #2563eb; margin-top: 4px;">${totalLoadingQty.toLocaleString()} <span style="font-size: 11.5px; font-weight: 600;">Trays</span></div>
                                </td>
                                <td style="width: 33.33%; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid #7c3aed; border-radius: 8px; padding: 10px 12px;">
                                    <div style="font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase;">Unloading QTY</div>
                                    <div style="font-size: 18px; font-weight: 800; color: #7c3aed; margin-top: 4px;">${totalUnloadingQty.toLocaleString()} <span style="font-size: 11.5px; font-weight: 600;">Trays</span></div>
                                </td>
                            </tr>
                        </table>

                        <!-- System Status & Backup Alert -->
                        <div style="background: #fffbea; border-left: 4px solid #f59e0b; padding: 14px 18px; border-radius: 6px; margin-bottom: 20px; font-size: 13px;">
                            <div style="font-weight: 700; color: #92400e; margin-bottom: 4px;">System Health & Ledger Totals:</div>
                            <div style="color: #78350f;">
                                - Total Active Customers: <strong>${allCustomers.length}</strong><br>
                                - Total Trays Currently with Customers: <strong style="color:#b91c1c;">${totalOutstandingTrays.toLocaleString()} Trays</strong><br>
                                - Automated Database JSON Backup: <strong>Successfully Created & Attached</strong>
                            </div>
                        </div>

                        <p style="font-size: 12.5px; color: #6b7280; margin: 16px 0 0 0;">
                            <strong>Attached Documents:</strong> Full system JSON database backup (${backupResult.filename}) and Customer Tray Balance Summary PDF report (${pdfFilename}).
                        </p>

                        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;">

                        <p style="font-size: 11.5px; color: #9ca3af; text-align: center; margin: 0;">
                            This is an automated operational audit message generated by <strong>Nelna Tray Management System</strong>.<br>
                            For inquiries or manual adjustment, please access the system dashboard.
                        </p>
                    </div>
                </div>
            `;

            const mailOptions = {
                from: `"${companyName}" <${emailUser}>`,
                to: receiver,
                subject: `${isCustomDate ? 'Executive Management Summary' : 'Weekly Executive Report'} & Stock Audit - ${companyName} (${startDate.toLocaleDateString('en-GB')} - ${endDate.toLocaleDateString('en-GB')})`,
                html: htmlContent,
                attachments: [
                    {
                        filename: backupResult.filename,
                        path: backupResult.filepath
                    }
                ]
            };

            if (customerBalancePdfBuffer) {
                mailOptions.attachments.push({
                    filename: pdfFilename,
                    content: customerBalancePdfBuffer,
                    contentType: 'application/pdf'
                });
            }

            if (chartPngBuffer) {
                mailOptions.attachments.push({
                    filename: 'branch-stock-allocation.png',
                    content: chartPngBuffer,
                    cid: 'branchStockChart',
                    contentDisposition: 'inline'
                });
            }

            // Try SMTP first when inline CID chart image is attached (ensures Outlook/desktop clients show the chart without blocking external URLs)
            const webhookUrl = process.env.EMAIL_WEBHOOK_URL;
            if (chartPngBuffer) {
                try {
                    const info = await this.sendMailWithFallback(mailOptions);
                    console.log(`[EMAIL] Comprehensive report sent successfully via SMTP to ${receiver}: ${info.messageId}`);
                    return true;
                } catch (smtpErr) {
                    console.warn('[EMAIL] Direct SMTP delivery failed, checking HTTPS Webhook fallback:', smtpErr.message);
                    if (!webhookUrl || !webhookUrl.trim().startsWith('http')) {
                        throw smtpErr;
                    }
                }
            }

            // Check for HTTPS Webhook (Bypasses Render cloud SMTP port blocking)
            if (webhookUrl && webhookUrl.trim().startsWith('http')) {
                console.log('[EMAIL] Dispatching email via Google Apps Script HTTPS Webhook (Port 443)...');
                const webhookAttachments = [];
                if (backupResult && backupResult.filepath && fs.existsSync(backupResult.filepath)) {
                    webhookAttachments.push({
                        filename: backupResult.filename,
                        mimeType: 'application/json',
                        base64: fs.readFileSync(backupResult.filepath).toString('base64')
                    });
                }
                if (customerBalancePdfBuffer) {
                    webhookAttachments.push({
                        filename: pdfFilename,
                        mimeType: 'application/pdf',
                        base64: customerBalancePdfBuffer.toString('base64')
                    });
                }

                const webhookHtml = htmlContent.replace(/cid:branchStockChart/g, branchStockChartUrl);
                const resp = await fetch(webhookUrl.trim(), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        to: receiver,
                        subject: mailOptions.subject,
                        htmlBody: webhookHtml,
                        senderName: companyName,
                        attachments: webhookAttachments
                    })
                });

                const resData = await resp.json();
                if (resData && resData.success) {
                    console.log(`[EMAIL] Comprehensive report delivered successfully via HTTPS Webhook to ${receiver}`);
                    return true;
                } else {
                    console.warn('[EMAIL] Webhook failed, attempting SMTP fallback:', resData ? resData.error : 'Unknown error');
                }
            }

            const info = await this.sendMailWithFallback(mailOptions);
            console.log(`[EMAIL] Comprehensive report sent successfully to ${receiver}: ${info.messageId}`);
            return true;
        } catch (error) {
            console.error('[EMAIL] Error sending executive summary report:', error.message || error);
            throw error;
        }
    }

    async sendGRNVarianceAlert(data) {
        try {
            const {
                transferDocNo,
                fromLocationId,
                fromLocationName,
                toLocationId,
                toLocationName,
                vehicleNo,
                dispatchedQty,
                receivedQty,
                variance,
                varianceReason,
                submittedBy,
                submittedAt,
                reviewUrl
            } = data;

            let globalReceiver = process.env.REPORT_RECEIVER || 'shehand@nelna.lk';
            let companyName = 'Nelna Agri Development (Pvt) Ltd';
            try {
                const SystemSettingModel = mongoose.model('SystemSetting');
                const setting = await SystemSettingModel.findById('global_config');
                if (setting) {
                    if (setting.emailReceiver) globalReceiver = setting.emailReceiver;
                    if (setting.companyName) companyName = setting.companyName;
                }
            } catch (e) {
                console.error('[EMAIL] Could not read settings for GRN alert:', e.message);
            }

            // Look up location-specific approval emails
            let toEmails = [];
            let ccEmails = [];
            let targetBranchName = toLocationName || 'Destination Branch';
            let recipientNote = '';

            try {
                const LocationModel = mongoose.model('Location');
                if (toLocationId) {
                    const toLoc = await LocationModel.findById(toLocationId).lean();
                    if (toLoc) {
                        targetBranchName = toLoc.name || targetBranchName;
                        if (toLoc.approvalEmail && toLoc.approvalEmail.trim()) {
                            toEmails = toLoc.approvalEmail
                                .split(',')
                                .map(e => e.trim())
                                .filter(e => e && e.includes('@'));
                        }
                    }
                }

                if (fromLocationId) {
                    const fromLoc = await LocationModel.findById(fromLocationId).lean();
                    if (fromLoc && fromLoc.approvalEmail && fromLoc.approvalEmail.trim()) {
                        const fromEmails = fromLoc.approvalEmail
                            .split(',')
                            .map(e => e.trim())
                            .filter(e => e && e.includes('@'));
                        fromEmails.forEach(e => {
                            if (!toEmails.includes(e) && !ccEmails.includes(e)) {
                                ccEmails.push(e);
                            }
                        });
                    }
                }
            } catch (locErr) {
                console.error('[EMAIL] Error resolving branch approval emails:', locErr.message);
            }

            // If no location-specific email configured for destination branch, fallback to global receiver
            if (toEmails.length === 0) {
                toEmails = globalReceiver.split(',').map(e => e.trim()).filter(e => e && e.includes('@'));
                if (toEmails.length === 0) toEmails = ['shehand@nelna.lk'];
                recipientNote = `Sent to Global System Alert Receiver (no custom email set for ${targetBranchName})`;
            } else {
                recipientNote = `Sent to designated approval recipient(s) for <strong>${targetBranchName}</strong> (${toEmails.join(', ')})`;
            }

            const isShortfall = variance < 0;
            const varianceSign = variance > 0 ? `+${variance}` : `${variance}`;
            const varianceType = isShortfall ? 'SHORTFALL' : 'EXCESS';
            const alertColor = isShortfall ? '#dc2626' : '#d97706';
            const alertBg = isShortfall ? '#fee2e2' : '#fef3c7';
            const alertBorder = isShortfall ? '#fca5a5' : '#fde68a';

            const subject = `[GRN VARIANCE APPROVAL NEEDED] [${targetBranchName}] Transfer: ${transferDocNo || 'N/A'} (${varianceSign} Trays)`;

            const htmlContent = `
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="utf-8">
                <style>
                    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0; padding: 20px; background-color: #f1f5f9; color: #1e293b; }
                    .email-card { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 15px rgba(0,0,0,0.08); border-top: 5px solid #144d37; }
                    .header { padding: 22px 25px; border-bottom: 2px solid #e2e8f0; }
                    .header h2 { margin: 0; color: #144d37; font-size: 19px; text-transform: uppercase; letter-spacing: 0.5px; }
                    .branch-badge { display: inline-block; background: #dcfce7; color: #166534; font-size: 12px; font-weight: 700; padding: 3px 10px; border-radius: 20px; margin-top: 6px; border: 1px solid #bbf7d0; font-family: monospace; }
                    .content { padding: 25px; }
                    .alert-box { background: \${alertBg}; border: 1.5px solid \${alertBorder}; border-radius: 8px; padding: 14px 18px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; }
                    .alert-box .title { font-weight: 700; color: \${alertColor}; font-size: 13.5px; }
                    .alert-box .val { font-size: 18px; font-weight: 800; color: \${alertColor}; }
                    table.details-table { width: 100%; border-collapse: collapse; margin-bottom: 25px; }
                    table.details-table td { padding: 9px 12px; border-bottom: 1px solid #e2e8f0; font-size: 13px; }
                    table.details-table td.lbl { width: 38%; color: #64748b; font-weight: 600; background: #f8fafc; }
                    table.details-table td.val { width: 62%; color: #0f172a; font-weight: 500; }
                    .btn-review { display: inline-block; background-color: #144d37; color: #ffffff !important; padding: 13px 28px; text-decoration: none; border-radius: 8px; font-weight: 700; font-size: 14px; text-align: center; box-shadow: 0 2px 6px rgba(20,77,55,0.3); }
                    .footer { background: #f8fafc; padding: 16px 25px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; line-height: 1.6; }
                </style>
            </head>
            <body>
                <div class="email-card">
                    <div class="header">
                        <h2>\${companyName}</h2>
                        <div class="branch-badge">📍 Target Branch: \${targetBranchName}</div>
                    </div>
                    <div class="content">
                        <div style="font-size: 15px; font-weight: 700; margin-bottom: 8px; color: #1e293b;">
                            ⚠️ GRN Quantity Discrepancy Awaiting Manager Approval
                        </div>
                        <div style="font-size: 13px; color: #475569; margin-bottom: 18px; line-height: 1.5;">
                            A stock transfer received at <strong>\${targetBranchName}</strong> has a physical count variance. Destination branch warehouse stock has <strong>not</strong> been altered pending your review and authorization.
                        </div>

                        <div class="alert-box">
                            <div class="title">Quantity Variance (\${varianceType}):</div>
                            <div class="val">\${varianceSign} Trays</div>
                        </div>

                        <table class="details-table">
                            <tr>
                                <td class="lbl">Transfer Ref No</td>
                                <td class="val"><strong>\${transferDocNo || 'N/A'}</strong></td>
                            </tr>
                            <tr>
                                <td class="lbl">Dispatched From</td>
                                <td class="val">\${fromLocationName || 'N/A'}</td>
                            </tr>
                            <tr>
                                <td class="lbl">Receiving Destination</td>
                                <td class="val"><strong>\${targetBranchName}</strong></td>
                            </tr>
                            <tr>
                                <td class="lbl">Dispatched Quantity</td>
                                <td class="val"><strong>\${dispatchedQty} Trays</strong></td>
                            </tr>
                            <tr>
                                <td class="lbl">Actual Received Quantity</td>
                                <td class="val"><strong style="color: \${alertColor}; font-size: 14px;">\${receivedQty} Trays</strong></td>
                            </tr>
                            <tr>
                                <td class="lbl">Variance</td>
                                <td class="val"><strong style="color: \${alertColor};">\${varianceSign} Trays (\${varianceType})</strong></td>
                            </tr>
                            <tr>
                                <td class="lbl">Variance Reason</td>
                                <td class="val" style="color: #b45309; font-weight: 600; font-style: italic;">\${varianceReason || 'No reason provided'}</td>
                            </tr>
                            <tr>
                                <td class="lbl">Vehicle Number</td>
                                <td class="val"><code>\${vehicleNo || 'N/A'}</code></td>
                            </tr>
                            <tr>
                                <td class="lbl">Submitted By</td>
                                <td class="val">\${submittedBy || 'System User'} (\${submittedAt})</td>
                            </tr>
                        </table>

                        <div style="text-align: center; margin: 25px 0 10px 0;">
                            <a href="\${reviewUrl}" class="btn-review" target="_blank">
                                🔍 Open & Review GRN in System
                            </a>
                        </div>
                        <div style="text-align: center; font-size: 11px; color: #94a3b8; margin-top: 8px;">
                            Opens the Receive Stock Approvals Queue in your browser
                        </div>
                    </div>
                    <div class="footer">
                        <div style="margin-bottom: 4px;">\${recipientNote}</div>
                        This is an automated operational alert from Nelna Tray Management System.<br>
                        No. 558, Avissawella Road, Ihala Bomiriya, Kaduwela | Tel: 0112054212 | 0761391535
                    </div>
                </div>
            </body>
            </html>
            `;

            const mailOptions = {
                from: `"Nelna Tray Management System" <${process.env.EMAIL_USER || 'nelnatray@gmail.com'}>`,
                to: toEmails.join(', '),
                ...(ccEmails.length > 0 ? { cc: ccEmails.join(', ') } : {}),
                subject: subject,
                html: htmlContent
            };

            const ccLog = mailOptions.cc ? ` (CC: [${mailOptions.cc}])` : '';
            console.log(`[EMAIL] Dispatching GRN variance alert to [${mailOptions.to}]${ccLog} for branch [${targetBranchName}]...`);
            const info = await this.sendMailWithFallback(mailOptions);
            console.log(`[EMAIL] GRN Variance alert sent successfully! MessageId: ${info ? info.messageId : 'OK'}`);
            return true;
        } catch (error) {
            console.error('[EMAIL ERROR] Failed to send GRN variance alert:', error.message || error);
            return false;
        }
    }
}

module.exports = new EmailService();
