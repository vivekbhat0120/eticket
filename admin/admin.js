// =========================================
// ADMIN DASHBOARD STATE & INITIALIZATION
// =========================================
const bookingTable = document.getElementById("bookingTable");
const message = document.getElementById("tableMessage");
const liveBadge = document.getElementById("liveBadge");
const toastContainer = document.getElementById("toastContainer");

// Data State
let allBookings = [];
let packages = [];
let recentlyAddedIds = new Set();
let eventSource = null;

// Pagination & Filtering State
let currentPage = 1;
let pageSize = 25;
let currentSearchTerm = "";
let selectedPackageFilter = "ALL";
let selectedStatusFilter = "ALL";
let selectedTicketFilter = "ALL";
let sortColumn = "id";
let sortDirection = "desc";

// Modal State
let confirmCallback = null;
let alertCallback = null;
let currentDownloadBooking = null;

// Image Preloading for PDFs
let preloadedLogoBase64 = null;
let preloadedQrBase64 = null;

function imageToDataUrl(url, format = "image/png") {
    return new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                canvas.width = img.naturalWidth || img.width;
                canvas.height = img.naturalHeight || img.height;
                const ctx = canvas.getContext("2d");
                ctx.drawImage(img, 0, 0);
                resolve(canvas.toDataURL(format));
            } catch (err) {
                resolve(null);
            }
        };
        img.onerror = () => resolve(null);
        img.src = url;
    });
}

// Preload assets for PDF generation
imageToDataUrl("/images/logo.jpeg", "image/jpeg").then(data => preloadedLogoBase64 = data);
imageToDataUrl("/images/siteqr.png", "image/png").then(data => preloadedQrBase64 = data);

// =========================================
// HELPER FORMATTERS (DATES, WHATSAPP, STATUS)
// =========================================
function escapeHtml(str) {
    if (!str) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function formatWhatsApp10(num) {
    if (!num) return "-";
    const digits = String(num).replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
    if (digits.length > 10) return digits.slice(-10);
    return digits || "-";
}

function formatDateShort(dateStr) {
    if (!dateStr || dateStr === "-" || dateStr === "N/A") return "-";

    const match = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        const year = match[1];
        const monthIdx = parseInt(match[2], 10) - 1;
        const day = match[3];
        const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        if (monthIdx >= 0 && monthIdx < 12) {
            return `${day} ${monthNames[monthIdx]} ${year}`;
        }
    }

    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const day = String(d.getDate()).padStart(2, "0");
    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${day} ${monthNames[d.getMonth()]} ${d.getFullYear()}`;
}

function getStatusClass(status) {
    if (status === "Confirmed" || status === "Payment Collected" || status === "Approved" || status === "Completed") return "completed";
    if (status === "Cancelled") return "cancelled";
    return "pending";
}

function getStatusDisplayText(status) {
    if (status === "Confirmed" || status === "Payment Collected" || status === "Approved" || status === "Completed") return "Completed";
    if (status === "Cancelled") return "Cancelled";
    return "Pending";
}

function formatMoney(amount) {
    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 0
    }).format(amount || 0);
}

function getPackageDisplayName(code) {
    const found = packages.find(p => p.code === code);
    if (found) return found.name;
    const defaults = {
        stag: "Stag Entry",
        couple: "Couple Entry",
        couple_stay: "Couple with Stay"
    };
    return defaults[code] || code;
}

// =========================================
// MODALS (CONFIRMATION, ALERT, DOWNLOAD OPTIONS)
// =========================================
const confirmModal = document.getElementById("confirmModal");
const confirmTitle = document.getElementById("confirmTitle");
const confirmMessage = document.getElementById("confirmMessage");
const confirmOkBtn = document.getElementById("confirmOkBtn");
const confirmCancelBtn = document.getElementById("confirmCancelBtn");

function showConfirmationModal({ title, messageText, confirmText = "Confirm", onConfirm }) {
    if (!confirmModal) {
        showCustomAlert({
            kicker: "Action unavailable",
            title: title || "Confirm Action",
            messageText: messageText || "Confirmation dialog is unavailable. Please refresh the page and try again."
        });
        return;
    }

    confirmTitle.textContent = title || "Confirm Action";
    confirmMessage.textContent = messageText || "Are you sure you want to perform this action?";
    confirmOkBtn.textContent = confirmText;

    confirmCallback = onConfirm;
    confirmModal.classList.add("active");
}

if (confirmCancelBtn) {
    confirmCancelBtn.addEventListener("click", () => {
        if (confirmModal) confirmModal.classList.remove("active");
        confirmCallback = null;
    });
}

if (confirmOkBtn) {
    confirmOkBtn.addEventListener("click", async () => {
        if (confirmModal) confirmModal.classList.remove("active");
        if (typeof confirmCallback === "function") {
            const cb = confirmCallback;
            confirmCallback = null;
            await cb();
        }
    });
}

if (confirmModal) {
    confirmModal.addEventListener("click", (e) => {
        if (e.target === confirmModal) {
            confirmModal.classList.remove("active");
            confirmCallback = null;
        }
    });
}

const alertModal = document.getElementById("alertModal");
const alertTitle = document.getElementById("alertTitle");
const alertMessage = document.getElementById("alertMessage");
const alertOkBtn = document.getElementById("alertOkBtn");
const alertKicker = document.getElementById("alertKicker");

function showCustomAlert({ title = "Notice", messageText, kicker = "Notification", onOk }) {
    if (!alertModal) {
        showToast(messageText, title, "info");
        if (onOk) onOk();
        return;
    }

    if (alertTitle) alertTitle.textContent = title;
    if (alertMessage) alertMessage.textContent = messageText;
    if (alertKicker) alertKicker.textContent = kicker;

    alertCallback = onOk || null;
    alertModal.classList.add("active");
}

if (alertOkBtn) {
    alertOkBtn.addEventListener("click", () => {
        if (alertModal) alertModal.classList.remove("active");
        if (typeof alertCallback === "function") {
            const cb = alertCallback;
            alertCallback = null;
            cb();
        }
    });
}

if (alertModal) {
    alertModal.addEventListener("click", (e) => {
        if (e.target === alertModal) {
            alertModal.classList.remove("active");
            alertCallback = null;
        }
    });
}

// Single Download Action Options Modal
const downloadModal = document.getElementById("downloadModal");
const downloadModalGuestInfo = document.getElementById("downloadModalGuestInfo");
const downloadETicketBtn = document.getElementById("downloadETicketBtn");
const downloadRegPdfBtn = document.getElementById("downloadRegPdfBtn");
const downloadCancelBtn = document.getElementById("downloadCancelBtn");

function showDownloadOptionsModal(booking) {
    if (!downloadModal) return;
    currentDownloadBooking = booking;
    if (downloadModalGuestInfo) {
        downloadModalGuestInfo.textContent = `Select document to download for ${booking.full_name || "Guest"} (${booking.ref_number || "-"}):`;
    }
    downloadModal.classList.add("active");
}

if (downloadCancelBtn) {
    downloadCancelBtn.addEventListener("click", () => {
        if (downloadModal) downloadModal.classList.remove("active");
        currentDownloadBooking = null;
    });
}

if (downloadModal) {
    downloadModal.addEventListener("click", (e) => {
        if (e.target === downloadModal) {
            downloadModal.classList.remove("active");
            currentDownloadBooking = null;
        }
    });
}

if (downloadETicketBtn) {
    downloadETicketBtn.addEventListener("click", async () => {
        if (!currentDownloadBooking) return;
        const booking = currentDownloadBooking;
        if (downloadModal) downloadModal.classList.remove("active");

        if (!booking.ticket_number) {
            try {
                const res = await fetch(`/api/admin/bookings/${booking.id}/generate-ticket`, { method: "POST" });
                const data = await res.json();
                if (!res.ok) throw new Error(data.message || "Failed to generate ticket");
                booking.ticket_number = data.ticketNumber;
                booking.status = data.booking?.status || "Payment Collected";
                await loadBookings(true);
            } catch (err) {
                showCustomAlert({ title: "Ticket Error", messageText: err.message || "Unable to generate ticket number.", kicker: "Error" });
                return;
            }
        }
        await generateTicketPdf(booking);
    });
}

if (downloadRegPdfBtn) {
    downloadRegPdfBtn.addEventListener("click", async () => {
        if (!currentDownloadBooking) return;
        const booking = currentDownloadBooking;
        if (downloadModal) downloadModal.classList.remove("active");
        await generateRegistrationPdf(booking);
    });
}

// =========================================
// DETAILS VIEW MODAL
// =========================================
const detailsModal = document.getElementById("detailsModal");
const detailsModalContent = document.getElementById("detailsModalContent");
const detailsCloseBtn = document.getElementById("detailsCloseBtn");
const detailsCloseHeaderBtn = document.getElementById("detailsCloseHeaderBtn");

function showGuestDetailsModal(booking) {
    if (!detailsModal || !detailsModalContent) return;

    const pkgName = getPackageDisplayName(booking.package);
    const formattedCheckin = formatDateShort(booking.checkin);
    const formattedCheckout = formatDateShort(booking.checkout);
    const stayText = booking.checkin ? `${formattedCheckin} to ${formattedCheckout} (${booking.stay_days || 1} Night(s))` : "Not Applicable";
    const statusClass = getStatusClass(booking.status);
    const statusText = getStatusDisplayText(booking.status);
    const waNumber = formatWhatsApp10(booking.whatsapp);
    const formattedDob = formatDateShort(booking.dob);

    detailsModalContent.innerHTML = `
        <div class="details-summary">
            <p class="details-summary-label">Booking Reference</p>
            <p class="details-summary-ref">${booking.ref_number || "-"}</p>
            <span class="status-pill ${statusClass}">${statusText}</span>
        </div>

        <div class="details-grid">
            <div class="details-item"><span class="details-label">Guest Name</span><span class="details-value">${escapeHtml(booking.full_name || "-")}</span></div>
            <div class="details-item"><span class="details-label">WhatsApp Number</span><span class="details-value">${waNumber}</span></div>
            <div class="details-item"><span class="details-label">Email Address</span><span class="details-value">${escapeHtml(booking.email || "-")}</span></div>
            <div class="details-item"><span class="details-label">DOB & Age</span><span class="details-value">${formattedDob} (${booking.age || "-"} Years)</span></div>
            <div class="details-item"><span class="details-label">Anniversary Date</span><span class="details-value">${formatDateShort(booking.anniversary)}</span></div>
            <div class="details-item"><span class="details-label">Selected Package</span><span class="details-value">${escapeHtml(pkgName)}</span></div>
            <div class="details-item details-item-full"><span class="details-label">Stay Duration</span><span class="details-value">${stayText}</span></div>
            <div class="details-item"><span class="details-label">Total Amount</span><span class="details-value details-value-amount">${formatMoney(booking.total_amount)}</span></div>
            <div class="details-item"><span class="details-label">Ticket Number</span><span class="details-value">${booking.ticket_number || "Not Generated"}</span></div>
            <div class="details-item details-item-full details-meta"><span class="details-label">Registered On</span><span class="details-value">${booking.created_at ? new Date(booking.created_at).toLocaleString("en-IN") : "-"}</span></div>
        </div>
    `;

    detailsModal.classList.add("active");
}

if (detailsCloseBtn) {
    detailsCloseBtn.addEventListener("click", () => {
        if (detailsModal) detailsModal.classList.remove("active");
    });
}
if (detailsCloseHeaderBtn) {
    detailsCloseHeaderBtn.addEventListener("click", () => {
        if (detailsModal) detailsModal.classList.remove("active");
    });
}
if (detailsModal) {
    detailsModal.addEventListener("click", (e) => {
        if (e.target === detailsModal) {
            detailsModal.classList.remove("active");
        }
    });
}

// =========================================
// TAB NAVIGATION
// =========================================
const tabBtnDashboard = document.getElementById("tabBtnDashboard");
const tabBtnBookings = document.getElementById("tabBtnBookings");
const viewDashboard = document.getElementById("viewDashboard");
const viewBookings = document.getElementById("viewBookings");

function switchTab(tabName) {
    if (tabName === "dashboard") {
        tabBtnDashboard.classList.add("active");
        tabBtnDashboard.setAttribute("aria-selected", "true");
        tabBtnBookings.classList.remove("active");
        tabBtnBookings.setAttribute("aria-selected", "false");

        viewDashboard.classList.add("active");
        viewBookings.classList.remove("active");
    } else {
        tabBtnBookings.classList.add("active");
        tabBtnBookings.setAttribute("aria-selected", "true");
        tabBtnDashboard.classList.remove("active");
        tabBtnDashboard.setAttribute("aria-selected", "false");

        viewBookings.classList.add("active");
        viewDashboard.classList.remove("active");
    }
}

if (tabBtnDashboard) tabBtnDashboard.addEventListener("click", () => switchTab("dashboard"));
if (tabBtnBookings) tabBtnBookings.addEventListener("click", () => switchTab("bookings"));

// =========================================
// DASHBOARD STATISTICS CARDS
// =========================================
function updateStatistics() {
    const totalBookings = allBookings.length;

    let pendingCount = 0;
    let approvedCount = 0;

    let totalStag = 0;
    let totalCouple = 0;
    let totalCoupleStay = 0;

    let stagAmount = 0;
    let coupleAmount = 0;
    let coupleStayAmount = 0;

    let amountCollected = 0;
    let amountPending = 0;

    allBookings.forEach(booking => {
        const isApproved = booking.status === "Confirmed" || booking.status === "Payment Collected" || booking.status === "Approved" || booking.status === "Completed";
        const isCancelled = booking.status === "Cancelled";

        if (isApproved) {
            approvedCount++;
            amountCollected += (booking.total_amount || 0);
        } else if (!isCancelled) {
            pendingCount++;
            amountPending += (booking.total_amount || 0);
        }

        const pkg = booking.package;
        const amt = Number(booking.total_amount || 0);

        if (pkg === "stag") {
            totalStag++;
            stagAmount += amt;
        } else if (pkg === "couple") {
            totalCouple++;
            coupleAmount += amt;
        } else if (pkg === "couple_stay") {
            totalCoupleStay++;
            coupleStayAmount += amt;
        }
    });

    const setEl = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    setEl("statTotalBookings", totalBookings);
    setEl("statPendingBookings", pendingCount);
    setEl("statApprovedBookings", approvedCount);

    setEl("statTotalStag", totalStag);
    setEl("statTotalCouple", totalCouple);
    setEl("statTotalCoupleStay", totalCoupleStay);

    setEl("statStagAmount", formatMoney(stagAmount));
    setEl("statCoupleAmount", formatMoney(coupleAmount));
    setEl("statCoupleStayAmount", formatMoney(coupleStayAmount));

    setEl("statAmountCollected", formatMoney(amountCollected));
    setEl("statAmountPending", formatMoney(amountPending));

    const badgeCount = document.getElementById("tabBadgeCount");
    if (badgeCount) badgeCount.textContent = totalBookings;
}

// =========================================
// SEARCH & HIGHLIGHTING
// =========================================
function highlightSearchTerm(text, term) {
    if (!text) return "-";
    const raw = String(text);
    if (!term) return escapeHtml(raw);

    const safeTerm = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(${safeTerm})`, "ig");
    return escapeHtml(raw).replace(regex, '<mark class="search-highlight">$1</mark>');
}

// =========================================
// DATA TABLE & FILTERING
// =========================================
function getFilteredAndSortedBookings() {
    let list = [...allBookings];

    // 1. Search filter
    if (currentSearchTerm.trim()) {
        const term = currentSearchTerm.trim().toLowerCase();
        const searchDigits = term.replace(/\D/g, "");

        list = list.filter(b => {
            const name = String(b.full_name || "").toLowerCase();
            const ref = String(b.ref_number || "").toLowerCase();
            const email = String(b.email || "").toLowerCase();
            const ticket = String(b.ticket_number || "").toLowerCase();
            const phone = formatWhatsApp10(b.whatsapp);

            return (
                name.includes(term) ||
                ref.includes(term) ||
                email.includes(term) ||
                ticket.includes(term) ||
                (searchDigits && phone.includes(searchDigits))
            );
        });
    }

    // 2. Package Filter
    if (selectedPackageFilter !== "ALL") {
        list = list.filter(b => b.package === selectedPackageFilter);
    }

    // 3. Payment Filter
    if (selectedStatusFilter !== "ALL") {
        if (selectedStatusFilter === "APPROVED") {
            list = list.filter(b => b.status === "Confirmed" || b.status === "Payment Collected" || b.status === "Approved" || b.status === "Completed");
        } else if (selectedStatusFilter === "PENDING") {
            list = list.filter(b => b.status !== "Confirmed" && b.status !== "Payment Collected" && b.status !== "Approved" && b.status !== "Completed" && b.status !== "Cancelled");
        } else if (selectedStatusFilter === "CANCELLED") {
            list = list.filter(b => b.status === "Cancelled");
        }
    }

    // 4. Ticket Filter
    if (selectedTicketFilter !== "ALL") {
        if (selectedTicketFilter === "HAS_TICKET") {
            list = list.filter(b => Boolean(b.ticket_number));
        } else if (selectedTicketFilter === "NO_TICKET") {
            list = list.filter(b => !b.ticket_number);
        }
    }

    // 5. Column Sorting
    list.sort((a, b) => {
        let valA = a[sortColumn] ?? "";
        let valB = b[sortColumn] ?? "";

        if (typeof valA === "string") valA = valA.toLowerCase();
        if (typeof valB === "string") valB = valB.toLowerCase();

        if (valA < valB) return sortDirection === "asc" ? -1 : 1;
        if (valA > valB) return sortDirection === "asc" ? 1 : -1;
        return 0;
    });

    return list;
}

function updatePaginationBar(filteredCount, startIndex, endIndex) {
    const summary = document.getElementById("paginationSummary");
    const prevBtn = document.getElementById("prevPageBtn");
    const nextBtn = document.getElementById("nextPageBtn");
    const pageIndicator = document.getElementById("pageIndicator");

    const totalPages = Math.ceil(filteredCount / pageSize) || 1;

    if (summary) {
        if (filteredCount === 0) {
            summary.textContent = "Showing 0 of 0 registrations";
        } else {
            summary.textContent = `Showing ${startIndex + 1} to ${endIndex} of ${filteredCount} registrations`;
        }
    }

    if (pageIndicator) {
        pageIndicator.textContent = `Page ${currentPage} of ${totalPages}`;
    }

    if (prevBtn) prevBtn.disabled = currentPage <= 1;
    if (nextBtn) nextBtn.disabled = currentPage >= totalPages;
}

function renderTable() {
    if (!bookingTable) return;
    bookingTable.replaceChildren();

    const filtered = getFilteredAndSortedBookings();
    const totalFiltered = filtered.length;

    if (totalFiltered === 0) {
        if (message) {
            message.textContent = allBookings.length === 0
                ? "No guest registrations received yet."
                : "No matching registrations found for the selected search/filters.";
        }
        updatePaginationBar(0, 0, 0);
        return;
    }

    if (message) message.textContent = `${totalFiltered} registration(s) found.`;

    const totalPages = Math.ceil(totalFiltered / pageSize) || 1;
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;

    const startIndex = (currentPage - 1) * pageSize;
    const endIndex = Math.min(startIndex + pageSize, totalFiltered);
    const paginatedList = filtered.slice(startIndex, endIndex);

    updatePaginationBar(totalFiltered, startIndex, endIndex);

    paginatedList.forEach(booking => {
        const row = document.createElement("tr");

        const statusClass = getStatusClass(booking.status);
        const statusText = getStatusDisplayText(booking.status);
        row.className = `row-${statusClass}`;
        if (recentlyAddedIds.has(booking.id)) {
            row.classList.add("new-row-highlight");
        }

        const formattedCheckin = formatDateShort(booking.checkin);
        const formattedCheckout = formatDateShort(booking.checkout);
        const stayText = booking.stay_days > 0 ? `${booking.stay_days} Day(s)` : "N/A";
        const pkgDisplay = getPackageDisplayName(booking.package);
        const waNumber = formatWhatsApp10(booking.whatsapp);

        // Highlight matching terms
        const refHtml = highlightSearchTerm(booking.ref_number, currentSearchTerm);
        const nameHtml = highlightSearchTerm(booking.full_name, currentSearchTerm);
        const phoneHtml = highlightSearchTerm(waNumber, currentSearchTerm);
        const emailHtml = highlightSearchTerm(booking.email, currentSearchTerm);
        const ticketHtml = highlightSearchTerm(booking.ticket_number || "Not Generated", currentSearchTerm);

        row.innerHTML = `
            <td><strong>${refHtml}</strong></td>
            <td>${nameHtml}</td>
            <td>${phoneHtml}</td>
            <td>${emailHtml}</td>
            <td>${pkgDisplay}</td>
            <td>${stayText}</td>
            <td>${formattedCheckin}</td>
            <td>${formattedCheckout}</td>
            <td><strong>${formatMoney(booking.total_amount)}</strong></td>
            <td><span class="status-pill ${statusClass}">${statusText}</span></td>
            <td>${ticketHtml}</td>
            <td class="action-cell"></td>
        `;

        // Row Click: Clicking anywhere on row opens Guest View Modal
        row.style.cursor = "pointer";
        row.addEventListener("click", (e) => {
            if (e.target.closest(".action-cell") || e.target.closest("button")) return;
            showGuestDetailsModal(booking);
        });

        const actionCell = row.querySelector(".action-cell");
        const btnGroup = document.createElement("div");
        btnGroup.className = "action-btn-group";

        // Action 1: Single Download Action Button (gives choice between E-Ticket and Reg PDF)
        const dlBtn = document.createElement("button");
        dlBtn.className = "act-btn download-main";
        dlBtn.title = "Download Documents (E-Ticket PDF / Registration PDF)";
        dlBtn.setAttribute("aria-label", "Download PDF documents");
        dlBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
        dlBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            showDownloadOptionsModal(booking);
        });
        btnGroup.appendChild(dlBtn);

        // Action 2: Mark Payment Completed
        const isCompleted = booking.status === "Confirmed" || booking.status === "Payment Collected" || booking.status === "Approved" || booking.status === "Completed";
        const payBtn = document.createElement("button");
        payBtn.className = "act-btn payment";
        payBtn.title = isCompleted ? "Payment Already Completed" : "Mark Payment Completed";
        payBtn.setAttribute("aria-label", "Mark payment completed");
        payBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>';
        payBtn.disabled = booking.status === "Cancelled" || isCompleted;
        payBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            showConfirmationModal({
                title: "Confirm Payment Collection",
                messageText: `Are you sure you want to mark payment as COMPLETED for ${booking.full_name} (${booking.ref_number})?`,
                confirmText: "Confirm Payment",
                onConfirm: async () => {
                    try {
                        const res = await fetch(`/api/admin/bookings/${booking.id}/collect-payment`, { method: "POST" });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.message || "Failed to process payment");
                        showToast(`Payment marked Completed for ${booking.full_name}. Ticket: ${data.ticketNumber}`, "Payment Completed", "success");
                        await loadBookings();
                    } catch (err) {
                        showCustomAlert({ title: "Payment Error", messageText: err.message || "Unable to process payment.", kicker: "Error" });
                    }
                }
            });
        });
        btnGroup.appendChild(payBtn);

        // Action 3: Send WhatsApp
        const waBtn = document.createElement("button");
        waBtn.className = "act-btn whatsapp";
        waBtn.title = booking.ticket_number ? "Send E-Ticket via WhatsApp" : "Send Confirmation via WhatsApp";
        waBtn.setAttribute("aria-label", "Send via WhatsApp");
        waBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/></svg>';
        waBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const msgType = booking.ticket_number ? "E-Ticket" : "Booking Confirmation";
            showConfirmationModal({
                title: `Send ${msgType} via WhatsApp`,
                messageText: `Send ${msgType} WhatsApp message to ${waNumber} for ${booking.full_name}?`,
                confirmText: "Send WhatsApp",
                onConfirm: async () => {
                    try {
                        const res = await fetch(`/api/admin/bookings/${booking.id}/send-whatsapp`, { method: "POST" });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.message || "Failed to process WhatsApp request");

                        if (data.whatsappUrl) {
                            window.open(data.whatsappUrl, "_blank", "noopener");
                        }

                        if (data.whatsappSent || data.status === "sent") {
                            showToast(`WhatsApp sent to ${waNumber}`, "WhatsApp Delivered", "success");
                        } else {
                            showToast(data.message || "WhatsApp opened for manual sending.", "WhatsApp Opened", "info");
                        }
                        await loadBookings();
                    } catch (err) {
                        showCustomAlert({ title: "WhatsApp Error", messageText: err.message || "Unable to send WhatsApp message.", kicker: "Error" });
                    }
                }
            });
        });
        btnGroup.appendChild(waBtn);

        // Action 4: Send Email
        const emailBtn = document.createElement("button");
        emailBtn.className = "act-btn email";
        emailBtn.title = booking.email ? (booking.ticket_number ? "Send E-Ticket via Email" : "Send Confirmation via Email") : "No email provided";
        emailBtn.setAttribute("aria-label", "Send via email");
        emailBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v16H4z" fill="none" stroke="none"/><path d="m4 6 8 7 8-7"/><rect x="3" y="5" width="18" height="14" rx="2"/></svg>';
        emailBtn.disabled = !booking.email;
        emailBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const msgType = booking.ticket_number ? "E-Ticket" : "Booking Confirmation";
            showConfirmationModal({
                title: `Send ${msgType} via Email`,
                messageText: `Send ${msgType} email to ${booking.email} for ${booking.full_name}?`,
                confirmText: "Send Email",
                onConfirm: async () => {
                    try {
                        const res = await fetch(`/api/admin/bookings/${booking.id}/send-email`, { method: "POST" });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.message || "Failed to send email");

                        if (data.mailtoUrl) {
                            window.location.href = data.mailtoUrl;
                        }

                        if (data.emailSent) {
                            showToast(`Email sent to ${booking.email}`, "Email Sent", "success");
                        } else {
                            showToast(data.message || "Mail client opened.", "Mail Client Opened", "info");
                        }
                        await loadBookings();
                    } catch (err) {
                        showCustomAlert({ title: "Email Error", messageText: err.message || "Unable to send email.", kicker: "Error" });
                    }
                }
            });
        });
        btnGroup.appendChild(emailBtn);

        actionCell.appendChild(btnGroup);
        bookingTable.appendChild(row);
    });
}

// =========================================
// SEARCH & FILTER INPUT LISTENERS
// =========================================
const searchInput = document.getElementById("bookingSearch");
if (searchInput) {
    searchInput.addEventListener("input", (e) => {
        currentSearchTerm = e.target.value;
        currentPage = 1;
        renderTable();
    });
}

function enhanceSelect(selectEl) {
    if (!selectEl || selectEl.dataset.enhanced === "true") return;
    const wrapper = document.createElement("div");
    wrapper.className = "custom-select";
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "custom-select-trigger";
    trigger.setAttribute("aria-haspopup", "listbox");
    trigger.setAttribute("aria-expanded", "false");

    const labelSpan = document.createElement("span");
    labelSpan.className = "custom-select-label";
    const caret = document.createElement("span");
    caret.className = "custom-select-caret";
    caret.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
    trigger.append(labelSpan, caret);

    const menu = document.createElement("div");
    menu.className = "custom-select-menu";
    menu.setAttribute("role", "listbox");

    const parent = selectEl.parentNode;
    parent.insertBefore(wrapper, selectEl);
    wrapper.appendChild(selectEl);
    wrapper.appendChild(trigger);
    wrapper.appendChild(menu);
    selectEl.classList.add("native-select-hidden");
    selectEl.dataset.enhanced = "true";

    function getSelectedOption() {
        return selectEl.options[selectEl.selectedIndex] || selectEl.options[0] || null;
    }

    function syncFromSelect() {
        const selected = getSelectedOption();
        labelSpan.textContent = selected ? selected.textContent : "Select";
        menu.replaceChildren();
        Array.from(selectEl.options).forEach((opt, idx) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "custom-select-option" + (idx === selectEl.selectedIndex ? " selected" : "");
            btn.textContent = opt.textContent;
            btn.dataset.value = opt.value;
            btn.setAttribute("role", "option");
            btn.setAttribute("aria-selected", idx === selectEl.selectedIndex ? "true" : "false");
            btn.addEventListener("click", () => {
                selectEl.value = opt.value;
                selectEl.dispatchEvent(new Event("change", { bubbles: true }));
                closeMenu();
                trigger.focus();
            });
            menu.appendChild(btn);
        });
    }

    function openMenu() {
        document.querySelectorAll(".custom-select.open").forEach(el => {
            if (el !== wrapper) {
                el.classList.remove("open");
                const t = el.querySelector(".custom-select-trigger");
                if (t) t.setAttribute("aria-expanded", "false");
            }
        });
        wrapper.classList.add("open");
        trigger.setAttribute("aria-expanded", "true");
    }
    function closeMenu() {
        wrapper.classList.remove("open");
        trigger.setAttribute("aria-expanded", "false");
    }

    trigger.addEventListener("click", () => {
        if (wrapper.classList.contains("open")) closeMenu(); else { syncFromSelect(); openMenu(); }
    });
    trigger.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!wrapper.classList.contains("open")) { syncFromSelect(); openMenu(); }
            const first = menu.querySelector(".custom-select-option");
            if (first) first.focus();
        } else if (e.key === "Escape") {
            closeMenu();
        }
    });
    menu.addEventListener("keydown", (e) => {
        const options = Array.from(menu.querySelectorAll(".custom-select-option"));
        const idx = options.indexOf(document.activeElement);
        if (e.key === "Escape") { e.preventDefault(); closeMenu(); trigger.focus(); }
        if (e.key === "ArrowDown") { e.preventDefault(); (options[idx + 1] || options[0])?.focus(); }
        if (e.key === "ArrowUp") { e.preventDefault(); (options[idx - 1] || options[options.length - 1])?.focus(); }
    });
    document.addEventListener("click", (e) => { if (!wrapper.contains(e.target)) closeMenu(); });

    selectEl.addEventListener("change", syncFromSelect);
    // Observe option changes (for package filter repopulation)
    const obs = new MutationObserver(syncFromSelect);
    obs.observe(selectEl, { childList: true, subtree: true, attributes: true, characterData: true });

    syncFromSelect();
}

function enhanceAllSelects(root = document) {
    root.querySelectorAll("select.filter-select, select.custom-dropdown").forEach(enhanceSelect);
}

const filterPkg = document.getElementById("filterPackage");
if (filterPkg) {
    filterPkg.addEventListener("change", (e) => {
        selectedPackageFilter = e.target.value;
        currentPage = 1;
        renderTable();
    });
}

const filterStat = document.getElementById("filterStatus");
if (filterStat) {
    filterStat.addEventListener("change", (e) => {
        selectedStatusFilter = e.target.value;
        currentPage = 1;
        renderTable();
    });
}

const filterTkt = document.getElementById("filterTicket");
if (filterTkt) {
    filterTkt.addEventListener("change", (e) => {
        selectedTicketFilter = e.target.value;
        currentPage = 1;
        renderTable();
    });
}

const pageSizeSel = document.getElementById("pageSizeSelect");
if (pageSizeSel) {
    pageSizeSel.addEventListener("change", (e) => {
        pageSize = Number(e.target.value) || 25;
        currentPage = 1;
        renderTable();
    });
}

const prevBtn = document.getElementById("prevPageBtn");
if (prevBtn) {
    prevBtn.addEventListener("click", () => {
        if (currentPage > 1) {
            currentPage--;
            renderTable();
        }
    });
}

const nextBtn = document.getElementById("nextPageBtn");
if (nextBtn) {
    nextBtn.addEventListener("click", () => {
        const filtered = getFilteredAndSortedBookings();
        const totalPages = Math.ceil(filtered.length / pageSize) || 1;
        if (currentPage < totalPages) {
            currentPage++;
            renderTable();
        }
    });
}

// Column Sorting Click Listeners
const SORT_ICON_DEFAULT = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7 15 5 5 5-5M7 9l5-5 5 5"/></svg>';
const SORT_ICON_ASC = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7 14 5-5 5 5"/></svg>';
const SORT_ICON_DESC = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7 10 5 5 5-5"/></svg>';

function updateSortIcons() {
    document.querySelectorAll("th.sortable").forEach(th => {
        const icon = th.querySelector(".sort-icon");
        const isActive = th.dataset.sort === sortColumn;
        th.classList.toggle("sorted", isActive);
        th.setAttribute("aria-sort", isActive ? (sortDirection === "asc" ? "ascending" : "descending") : "none");
        if (icon) icon.innerHTML = !isActive ? SORT_ICON_DEFAULT : (sortDirection === "asc" ? SORT_ICON_ASC : SORT_ICON_DESC);
    });
}

document.querySelectorAll("th.sortable .sort-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        const th = btn.closest("th.sortable");
        if (!th) return;
        const col = th.getAttribute("data-sort");
        if (sortColumn === col) {
            sortDirection = sortDirection === "asc" ? "desc" : "asc";
        } else {
            sortColumn = col;
            sortDirection = "asc";
        }
        updateSortIcons();
        renderTable();
    });
});
updateSortIcons();

// Excel Export Button
const exportBtn = document.getElementById("exportExcelBtn");
if (exportBtn) {
    exportBtn.addEventListener("click", () => {
        showConfirmationModal({
            title: "Export Registrations to Excel",
            messageText: "Are you sure you want to download all booking registration records in an Excel file?",
            confirmText: "Download Excel",
            onConfirm: () => {
                window.location.href = "/api/admin/bookings/export.xlsx";
            }
        });
    });
}

// Refresh Buttons
const refreshBtn = document.getElementById("refreshButton");
if (refreshBtn) {
    refreshBtn.addEventListener("click", () => {
        showConfirmationModal({
            title: "Refresh Bookings",
            messageText: "Refresh the bookings list and dashboard statistics now?",
            confirmText: "Refresh",
            onConfirm: async () => { await loadBookings(); }
        });
    });
}

const reloadPkgBtn = document.getElementById("reloadPackagesBtn");
if (reloadPkgBtn) {
    reloadPkgBtn.addEventListener("click", () => {
        showConfirmationModal({
            title: "Reload Package Settings",
            messageText: "Reload package pricing and configuration from the server?",
            confirmText: "Reload",
            onConfirm: async () => { await loadPackagesConfig(); }
        });
    });
}

// Logout Button
const logoutBtn = document.getElementById("logoutButton");
if (logoutBtn) {
    logoutBtn.addEventListener("click", () => {
        showConfirmationModal({
            title: "Logout Confirmation",
            messageText: "Are you sure you want to log out of the admin panel?",
            confirmText: "Logout",
            onConfirm: async () => {
                if (eventSource) eventSource.close();
                const response = await fetch("/api/admin/logout", { method: "POST" });
                if (response.ok) {
                    window.location.href = "/admin/login";
                } else {
                    showCustomAlert({ title: "Logout Error", messageText: "Unable to log out. Please try again.", kicker: "Error" });
                }
            }
        });
    });
}

// =========================================
// REAL-TIME SSE & TOASTS
// =========================================
function setLiveStatus(isLive, text) {
    if (!liveBadge) return;
    const label = liveBadge.querySelector(".live-badge-text");
    if (isLive) {
        liveBadge.className = "live-badge is-live";
        if (label) label.textContent = "Live";
        liveBadge.title = "Live updates connected";
    } else {
        liveBadge.className = "live-badge is-disconnected";
        if (label) label.textContent = text || "Reconnecting...";
        liveBadge.title = "Live updates reconnecting";
    }
}

function handleNewBooking(booking) {
    if (!booking || !booking.id) return;
    recentlyAddedIds.add(booking.id);

    const existsIndex = allBookings.findIndex(b => b.id === booking.id);
    if (existsIndex >= 0) {
        allBookings[existsIndex] = booking;
    } else {
        allBookings.unshift(booking);
    }

    updateStatistics();
    renderTable();

    const pkgName = getPackageDisplayName(booking.package);
    showToast(`${booking.full_name} (${pkgName}) â€¢ Ref: ${booking.ref_number || "New"}`, "New Guest Registration", "info");

    setTimeout(() => {
        recentlyAddedIds.delete(booking.id);
        renderTable();
    }, 4000);
}

function handleBookingUpdated(booking) {
    if (!booking || !booking.id) return;
    const idx = allBookings.findIndex(b => b.id === booking.id);
    if (idx >= 0) {
        allBookings[idx] = booking;
    } else {
        allBookings.unshift(booking);
    }

    updateStatistics();
    renderTable();
}

function initLiveEvents() {
    if (eventSource) eventSource.close();

    try {
        eventSource = new EventSource("/api/admin/events");
        eventSource.onopen = () => setLiveStatus(true);
        eventSource.onmessage = (event) => {
            if (!event.data) return;
            try {
                const data = JSON.parse(event.data);
                if (data.type === "new_booking" && data.booking) {
                    handleNewBooking(data.booking);
                } else if (data.type === "booking_updated" && data.booking) {
                    handleBookingUpdated(data.booking);
                }
            } catch (err) {
                console.error("Parse live event error:", err);
            }
        };
        eventSource.onerror = () => setLiveStatus(false, "Reconnecting...");
    } catch (e) {
        setLiveStatus(false, "Offline");
    }
}

function showToast(messageText, title = "Notification", type = "info") {
    if (!toastContainer) return;
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    const icons = {
        info: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5l3 2"/></svg>',
        success: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>',
        error: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/></svg>'
    };
    toast.innerHTML = `
        <div class="toast-icon">${icons[type] || icons.info}</div>
        <div class="toast-content">
            <strong class="toast-title">${title}</strong>
            <p class="toast-message">${messageText}</p>
        </div>
        <button class="toast-close" type="button" aria-label="Dismiss notification">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
    `;

    toast.querySelector(".toast-close").addEventListener("click", () => {
        toast.classList.add("toast-fade-out");
        setTimeout(() => toast.remove(), 250);
    });

    toastContainer.appendChild(toast);
    setTimeout(() => {
        if (toast.isConnected) {
            toast.classList.add("toast-fade-out");
            setTimeout(() => toast.remove(), 250);
        }
    }, 6000);
}

// =========================================
// DATA FETCHING & PACKAGE CONFIGURATION
// =========================================
async function loadBookings(silent = false) {
    if (!silent && message) message.textContent = "Loading registrations...";

    try {
        const response = await fetch("/api/admin/bookings");
        if (response.status === 401) {
            window.location.href = "/admin/login";
            return;
        }

        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "Failed to load bookings.");

        allBookings = result.bookings || [];

        updateStatistics();
        renderTable();
    } catch (error) {
        if (!silent && message) message.textContent = error.message;
    }
}

function populatePackageFilterOptions() {
    const sel = document.getElementById("filterPackage");
    if (!sel) return;
    const current = sel.value || "ALL";
    const defaults = [
        { code: "stag", name: "Stag Entry" },
        { code: "couple", name: "Couple Entry" },
        { code: "couple_stay", name: "Couple with Stay" }
    ];
    const source = (packages && packages.length) ? packages : defaults;
    sel.replaceChildren();
    const allOpt = document.createElement("option");
    allOpt.value = "ALL";
    allOpt.textContent = "All Packages";
    sel.appendChild(allOpt);
    source.forEach(pkg => {
        const opt = document.createElement("option");
        opt.value = pkg.code;
        opt.textContent = pkg.name || pkg.code;
        sel.appendChild(opt);
    });
    // preserve selection if still present
    const has = Array.from(sel.options).some(o => o.value === current);
    sel.value = has ? current : "ALL";
    selectedPackageFilter = sel.value;
    // custom dropdown sync is handled by MutationObserver; avoid triggering table re-render here
}

async function loadPackagesConfig() {
    const grid = document.getElementById("packagesConfigGrid");

    try {
        const response = await fetch("/api/admin/packages");
        if (!response.ok) throw new Error("Failed to load packages");
        const data = await response.json();
        packages = data.packages || [];
        populatePackageFilterOptions();
        if (!grid) return;
        grid.replaceChildren();

        packages.forEach(pkg => {
            const card = document.createElement("div");
            card.className = "package-config-card";
            const pkgCode = String(pkg.code || "");
            const pkgName = String(pkg.name || "");
            const pkgDesc = String(pkg.description || "");
            const pkgPrice = Number(pkg.price || 0);

            card.innerHTML = `
                <div class="package-config-card-head">
                    <div>
                        <p class="package-config-code">${pkgCode.replace(/_/g, " ")}</p>
                        <h4 class="package-config-title">${escapeHtml(pkgName) || "Package"}</h4>
                    </div>
                </div>
                <div class="package-config-fields">
                    <div class="field-group">
                        <label class="field-label" for="pkg_name_${pkgCode}">Package name</label>
                        <input class="pkg-input" type="text" id="pkg_name_${pkgCode}" value="${escapeHtml(pkgName)}">
                    </div>
                    <div class="field-group">
                        <label class="field-label" for="pkg_price_${pkgCode}">Price (INR)</label>
                        <input class="pkg-input" type="number" id="pkg_price_${pkgCode}" min="1" value="${pkgPrice}">
                    </div>
                    <div class="field-group field-group-full">
                        <label class="field-label" for="pkg_desc_${pkgCode}">Description</label>
                        <input class="pkg-input" type="text" id="pkg_desc_${pkgCode}" value="${escapeHtml(pkgDesc)}">
                    </div>
                </div>
                <div class="package-config-actions">
                    <button type="button" class="btn btn-primary-soft pkg-save-btn" data-code="${pkgCode}">
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z"/><path d="M17 21v-8H7v8M7 3v5h8"/></svg>
                        <span>Save Changes</span>
                    </button>
                </div>
            `;

            const saveBtn = card.querySelector(".pkg-save-btn");
            const saveBtnLabel = saveBtn ? saveBtn.querySelector("span") : null;
            saveBtn.addEventListener("click", () => {
                const nameVal = document.getElementById(`pkg_name_${pkgCode}`).value;
                const priceVal = Number(document.getElementById(`pkg_price_${pkgCode}`).value);
                const descVal = document.getElementById(`pkg_desc_${pkgCode}`).value;

                if (!nameVal.trim() || !priceVal || priceVal <= 0) {
                    showCustomAlert({ title: "Invalid Package", messageText: "Please enter a valid package name and price.", kicker: "Validation Error" });
                    return;
                }

                showConfirmationModal({
                    title: "Update Package Pricing",
                    messageText: `Are you sure you want to update ${pkgName} to "${nameVal}" priced at â‚¹${priceVal.toLocaleString("en-IN")}?`,
                    confirmText: "Save Package",
                    onConfirm: async () => {
                        saveBtn.disabled = true;
                        if (saveBtnLabel) saveBtnLabel.textContent = "Saving...";
                        try {
                            const res = await fetch(`/api/admin/packages/${pkgCode}`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ name: nameVal, price: priceVal, description: descVal })
                            });
                            const resData = await res.json();
                            if (!res.ok) throw new Error(resData.message || "Failed to save");
                            showToast(resData.message || "Package updated.", "Pricing Updated", "success");
                            await loadPackagesConfig();
                        } catch (err) {
                            showCustomAlert({ title: "Save Error", messageText: err.message || "Unable to save package settings.", kicker: "Error" });
                        } finally {
                            saveBtn.disabled = false;
                            if (saveBtnLabel) saveBtnLabel.textContent = "Save Changes";
                        }
                    }
                });
            });

            grid.appendChild(card);
        });
    } catch (err) {
        grid.innerHTML = `<p class="empty-state-inline error">Error loading package configuration: ${escapeHtml(err.message || "Unknown error")}</p>`;
    }
}

// =========================================
// PDF GENERATION (REGISTRATION & E-TICKET)
// =========================================
async function generateRegistrationPdf(booking) {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        showCustomAlert({ title: "PDF Error", messageText: "PDF generator library failed to load.", kicker: "Error" });
        return;
    }

    try {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
        const pageWidth = doc.internal.pageSize.getWidth();

        const gold = [138, 109, 50];
        const dark = [29, 25, 10];
        const muted = [117, 109, 91];
        const margin = 14;

        // Header Background
        doc.setFillColor(29, 25, 10);
        doc.rect(0, 0, pageWidth, 42, "F");

        let headerTextX = margin;
        if (preloadedLogoBase64) {
            try {
                doc.addImage(preloadedLogoBase64, "JPEG", margin, 6, 28, 28);
                headerTextX = margin + 34;
            } catch (err) { }
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(16);
        doc.setTextColor(232, 212, 168);
        doc.text("LORDS SAHYADRI RESORT", headerTextX, 16);

        doc.setFontSize(9);
        doc.setFont("helvetica", "normal");
        doc.setTextColor(200, 190, 170);
        doc.text("NEW YEAR'S EVE GALA CELEBRATION 2027", headerTextX, 23);

        doc.setFontSize(8);
        doc.setTextColor(170, 160, 140);
        doc.text("Event Date: 31st December 2026 | 7:00 PM Onwards", headerTextX, 30);

        let y = 52;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(14);
        doc.setTextColor(...dark);
        doc.text("REGISTRATION CONFIRMATION", margin, y);

        y += 6;
        doc.setFillColor(248, 243, 232);
        doc.setDrawColor(216, 201, 173);
        doc.roundedRect(margin, y, pageWidth - (margin * 2), 20, 3, 3, "FD");

        doc.setFontSize(8);
        doc.setTextColor(...muted);
        doc.text("BOOKING REFERENCE NUMBER", margin + 6, y + 6);

        doc.setFontSize(14);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(...gold);
        doc.text(booking.ref_number || "-", margin + 6, y + 14);

        const statusText = getStatusDisplayText(booking.status).toUpperCase();
        doc.setFillColor(254, 243, 199);
        doc.roundedRect(pageWidth - margin - 42, y + 4, 36, 12, 2, 2, "F");
        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(180, 83, 9);
        doc.text(`PAYMENT ${statusText === "COMPLETED" ? "COMPLETED" : "PENDING"}`, pageWidth - margin - 24, y + 11.5, { align: "center" });

        y += 24;
        doc.setFillColor(254, 242, 242);
        doc.setDrawColor(252, 165, 165);
        doc.roundedRect(margin, y, pageWidth - (margin * 2), 16, 2, 2, "FD");

        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(185, 28, 28);
        doc.text("IMPORTANT: THIS IS A REGISTRATION CONFIRMATION, NOT AN ENTRY TICKET.", margin + 5, y + 6);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(120, 40, 40);
        doc.text("This document confirms your registration details. Official E-Ticket is required for venue entry.", margin + 5, y + 11.5);

        y += 22;
        doc.setFillColor(248, 243, 232);
        doc.rect(margin, y, pageWidth - (margin * 2), 7, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.setTextColor(...gold);
        doc.text("GUEST REGISTRATION DETAILS", margin + 4, y + 5);

        y += 10;
        const col1X = margin + 4;

        const detailsList = [
            ["Guest Full Name", booking.full_name || "-"],
            ["WhatsApp Number", formatWhatsApp10(booking.whatsapp)],
            ["Email Address", booking.email || "-"],
            ["Date of Birth / Age", `${formatDateShort(booking.dob)} (${booking.age || "-"} Years)`],
            ["Anniversary Date", formatDateShort(booking.anniversary)]
        ];

        detailsList.forEach(([label, val], idx) => {
            const rowY = y + (idx * 11);
            doc.setFontSize(8);
            doc.setFont("helvetica", "bold");
            doc.setTextColor(...muted);
            doc.text(label + ":", col1X, rowY);

            doc.setFont("helvetica", "normal");
            doc.setTextColor(...dark);
            doc.text(String(val), col1X, rowY + 5);
        });

        y += (detailsList.length * 11) + 4;
        doc.setFillColor(248, 243, 232);
        doc.rect(margin, y, pageWidth - (margin * 2), 7, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.setTextColor(...gold);
        doc.text("PACKAGE & PAYMENT SUMMARY", margin + 4, y + 5);

        y += 10;
        const pkgName = getPackageDisplayName(booking.package);
        const formattedCheckin = formatDateShort(booking.checkin);
        const formattedCheckout = formatDateShort(booking.checkout);

        doc.setFontSize(8);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(...muted);
        doc.text("Selected Package:", margin + 6, y + 4);

        doc.setFont("helvetica", "bold");
        doc.setFontSize(10);
        doc.setTextColor(...dark);
        doc.text(pkgName, margin + 6, y + 10);

        if (booking.checkin) {
            doc.setFontSize(8);
            doc.setFont("helvetica", "bold");
            doc.setTextColor(...muted);
            doc.text("Stay Duration:", margin + 6, y + 17);

            doc.setFont("helvetica", "normal");
            doc.setTextColor(...dark);
            doc.text(`${formattedCheckin} to ${formattedCheckout} (${booking.stay_days || 1} Night(s))`, margin + 6, y + 23);
        }

        doc.setFillColor(248, 243, 232);
        doc.roundedRect(pageWidth - margin - 55, y + 2, 50, 22, 2, 2, "F");
        doc.setFontSize(7.5);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(...muted);
        doc.text("TOTAL AMOUNT", pageWidth - margin - 30, y + 8, { align: "center" });

        doc.setFontSize(12);
        doc.setTextColor(...gold);
        doc.text(formatMoney(booking.total_amount), pageWidth - margin - 30, y + 16, { align: "center" });

        y += 32;
        doc.setFillColor(250, 248, 243);
        doc.setDrawColor(230, 222, 206);
        doc.roundedRect(margin, y, pageWidth - (margin * 2), 40, 3, 3, "FD");

        const qrBoxSize = 30;
        const qrX = pageWidth - margin - qrBoxSize - 6;
        const qrY = y + 5;

        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(...gold);
        doc.text("RESORT CONTACT & LOCATION", margin + 6, y + 7);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(...dark);
        doc.text("Website: sahyadriresort.com", margin + 6, y + 14);
        doc.text("Contact: +91 73777 34777 / +91 90368 54888", margin + 6, y + 20);
        doc.text("Email: gmlsrs@lordshotels.com", margin + 6, y + 26);
        doc.text("Address: Byrapura Village, Sagara Taluk, Shivamogga, Karnataka 577412", margin + 6, y + 32);

        if (preloadedQrBase64) {
            try {
                doc.addImage(preloadedQrBase64, "PNG", qrX, qrY, qrBoxSize, qrBoxSize);
            } catch (err) { }
        }

        doc.setFontSize(7);
        doc.setTextColor(...muted);
        doc.text("Lords Sahyadri Resort Â© 2026. All rights reserved. â€¢ Registration confirmation only, NOT entry ticket.", pageWidth / 2, 290, { align: "center" });

        doc.save(`Registration_Confirmation_${booking.ref_number || "LSR"}.pdf`);
        showToast(`Registration Confirmation PDF downloaded.`, "PDF Ready", "success");
    } catch (err) {
        showCustomAlert({ title: "PDF Error", messageText: err.message || "Failed to generate PDF.", kicker: "Error" });
    }
}

// E-TICKET PDF (attractive, branded, minimal fields as requested)
async function generateTicketPdf(booking) {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        showCustomAlert({ title: "PDF Error", messageText: "PDF generator library failed to load.", kicker: "Error" });
        return;
    }

    try {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        const margin = 12;

        const gold = [184, 134, 11];
        const goldSoft = [234, 197, 108];
        const navy = [15, 23, 42];
        const ink = [31, 41, 55];
        const muted = [100, 116, 139];
        const cream = [253, 251, 247];

        // Decorative frame
        doc.setDrawColor(...gold);
        doc.setLineWidth(1);
        doc.rect(5, 5, pageWidth - 10, pageHeight - 10);
        doc.setLineWidth(0.3);
        doc.rect(7, 7, pageWidth - 14, pageHeight - 14);

        // Header
        doc.setFillColor(...navy);
        doc.rect(margin, margin, pageWidth - margin * 2, 42, "F");
        doc.setFillColor(212, 175, 55);
        doc.rect(margin, margin + 40, pageWidth - margin * 2, 2, "F");

        let textX = margin + 6;
        if (preloadedLogoBase64) {
            try {
                doc.setFillColor(255, 255, 255);
                doc.roundedRect(margin + 5, margin + 5, 32, 32, 3, 3, "F");
                doc.addImage(preloadedLogoBase64, "JPEG", margin + 7, margin + 7, 28, 28);
                textX = margin + 42;
            } catch (e) {}
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(18);
        doc.setTextColor(...goldSoft);
        doc.text("LORDS SAHYADRI RESORT", textX, margin + 14);

        doc.setFontSize(9.5);
        doc.setTextColor(255, 255, 255);
        doc.text("NEW YEAR'S EVE GALA CELEBRATION 2027", textX, margin + 22);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(8);
        doc.setTextColor(203, 213, 225);
        doc.text("Official Entry E-Ticket | 31 Dec 2026 | 7:00 PM Onwards", textX, margin + 29);

        // Ticket/Ref hero card
        const fullTicketNum = booking.ticket_number || `LSR-TKT-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
        const last5Digits = String(fullTicketNum).slice(-5);
        const yHero = margin + 50;

        doc.setFillColor(...cream);
        doc.setDrawColor(212, 175, 55);
        doc.setLineWidth(0.6);
        doc.roundedRect(margin, yHero, pageWidth - margin * 2, 38, 4, 4, "FD");

        doc.setFillColor(245, 237, 218);
        doc.roundedRect(margin, yHero, pageWidth - margin * 2, 10, 4, 4, "F");
        doc.rect(margin, yHero + 6, pageWidth - margin * 2, 4, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(122, 90, 18);
        doc.text("TICKET & BOOKING REFERENCE", margin + 8, yHero + 6.8);

        doc.setFontSize(11);
        doc.setTextColor(...ink);
        doc.text(`Ticket No: ${fullTicketNum}`, margin + 8, yHero + 19);
        doc.setFontSize(9.5);
        doc.setTextColor(71, 85, 105);
        doc.text(`Booking Ref: ${booking.ref_number || "-"}`, margin + 8, yHero + 27);

        // Pass code badge
        const badgeW = 56;
        const badgeX = pageWidth - margin - badgeW - 8;
        doc.setFillColor(...navy);
        doc.roundedRect(badgeX, yHero + 13, badgeW, 18, 3, 3, "F");
        doc.setDrawColor(...goldSoft);
        doc.setLineWidth(0.5);
        doc.roundedRect(badgeX, yHero + 13, badgeW, 18, 3, 3, "S");
        doc.setFontSize(7);
        doc.setTextColor(...goldSoft);
        doc.text("PASS CODE", badgeX + badgeW / 2, yHero + 18.5, { align: "center" });
        doc.setFontSize(15);
        doc.setTextColor(255, 255, 255);
        doc.text(last5Digits, badgeX + badgeW / 2, yHero + 27, { align: "center" });

        // Guest details (only requested fields)
        const yDetailsTitle = yHero + 48;
        doc.setFillColor(...navy);
        doc.rect(margin, yDetailsTitle, pageWidth - margin * 2, 8, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.setTextColor(...goldSoft);
        doc.text("GUEST DETAILS", margin + 6, yDetailsTitle + 5.4);

        const details = [
            ["Guest Name", booking.full_name || "-"],
            ["Age", `${booking.age ?? "-"} Years`],
            ["Package", getPackageDisplayName(booking.package)]
        ];

        let rowY = yDetailsTitle + 12;
        details.forEach(([label, value]) => {
            doc.setFillColor(250, 248, 243);
            doc.setDrawColor(232, 224, 206);
            doc.setLineWidth(0.3);
            doc.roundedRect(margin, rowY, pageWidth - margin * 2, 16, 2.5, 2.5, "FD");
            doc.setFont("helvetica", "bold");
            doc.setFontSize(8);
            doc.setTextColor(110, 101, 85);
            doc.text(label.toUpperCase(), margin + 6, rowY + 5.5);
            doc.setFontSize(11);
            doc.setTextColor(...ink);
            doc.text(String(value), margin + 6, rowY + 12);
            rowY += 20;
        });

        // Resort contact section
        const yContact = rowY + 4;
        doc.setFillColor(253, 251, 247);
        doc.setDrawColor(212, 175, 55);
        doc.setLineWidth(0.5);
        doc.roundedRect(margin, yContact, pageWidth - margin * 2, 42, 3, 3, "FD");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(9);
        doc.setTextColor(122, 90, 18);
        doc.text("RESORT CONTACT & LOCATION", margin + 6, yContact + 8);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.3);
        doc.setTextColor(...ink);
        doc.text("Lords Sahyadri Resort", margin + 6, yContact + 16);
        doc.text("Website: sahyadriresort.com", margin + 6, yContact + 22);
        doc.text("Contact: +91 73777 34777 / +91 90368 54888", margin + 6, yContact + 28);
        doc.text("Email: gmlsrs@lordshotels.com", margin + 6, yContact + 34);
        doc.text("Address: Byrapura Village, Sagara Taluk, Shivamogga, Karnataka 577412", margin + 6, yContact + 40, { maxWidth: pageWidth - margin * 2 - 56 });

        if (preloadedQrBase64) {
            try {
                const qrSize = 28;
                const qrX = pageWidth - margin - qrSize - 6;
                const qrY = yContact + 8;
                doc.setFillColor(255, 255, 255);
                doc.setDrawColor(212, 175, 55);
                doc.roundedRect(qrX - 2, qrY - 2, qrSize + 4, qrSize + 4, 2, 2, "FD");
                doc.addImage(preloadedQrBase64, "PNG", qrX, qrY, qrSize, qrSize);
            } catch (e) {}
        }

        // Footer note
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.5);
        doc.setTextColor(...muted);
        doc.text("Please present this e-ticket at entry. Valid for the registered guest/package.", pageWidth / 2, pageHeight - 10, { align: "center" });

        doc.save(`E_Ticket_${fullTicketNum}.pdf`);
        showToast(`E-Ticket PDF downloaded successfully.`, "Ticket Downloaded", "success");
    } catch (err) {
        showCustomAlert({ title: "PDF Error", messageText: err.message || "Failed to generate E-Ticket PDF.", kicker: "Error" });
    }
}
// Initial Kickoff
enhanceAllSelects();
loadPackagesConfig();
loadBookings();
initLiveEvents();






