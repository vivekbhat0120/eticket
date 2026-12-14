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
let currentSendBooking = null;
let currentSendChannel = "whatsapp";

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

// Build a crisp PNG QR code for a guest's private e-ticket link.
function createQrPngDataUrl(text, targetSize = 512) {
    if (typeof qrcode !== "function" || !text) return null;

    try {
        const qr = qrcode(0, "M");
        qr.addData(text);
        qr.make();

        const count = qr.getModuleCount();
        const quietZone = 4;
        const totalModules = count + quietZone * 2;
        const scale = Math.max(2, Math.floor(targetSize / totalModules));
        const size = totalModules * scale;

        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, size, size);
        ctx.fillStyle = "#0f172a";

        for (let row = 0; row < count; row++) {
            for (let col = 0; col < count; col++) {
                if (qr.isDark(row, col)) {
                    ctx.fillRect(
                        (col + quietZone) * scale,
                        (row + quietZone) * scale,
                        scale,
                        scale
                    );
                }
            }
        }

        return canvas.toDataURL("image/png");
    } catch (error) {
        return null;
    }
}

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

        if (!booking.ticket_number || !booking.ticket_token) {
            try {
                const res = await fetch(`/api/admin/bookings/${booking.id}/generate-ticket`, { method: "POST" });
                const data = await res.json();
                if (!res.ok) throw new Error(data.message || "Failed to generate ticket");
                if (data.booking) Object.assign(booking, data.booking);
                booking.ticket_number = data.ticketNumber || booking.ticket_number;
                booking.ticket_url = data.ticketUrl || booking.ticket_url;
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
// SEND OPTIONS (WHATSAPP / EMAIL)
// =========================================
const sendModal = document.getElementById("sendModal");
const sendModalKicker = document.getElementById("sendModalKicker");
const sendModalTitle = document.getElementById("sendModalTitle");
const sendModalGuestInfo = document.getElementById("sendModalGuestInfo");
const sendRegBtn = document.getElementById("sendRegBtn");
const sendTicketBtn = document.getElementById("sendTicketBtn");
const sendCancelBtn = document.getElementById("sendCancelBtn");

function showSendOptionsModal(booking, channel = "whatsapp") {
    if (!sendModal) return;

    currentSendBooking = booking;
    currentSendChannel = channel === "email" ? "email" : "whatsapp";

    const isEmail = currentSendChannel === "email";

    if (sendModalKicker) {
        sendModalKicker.textContent = isEmail ? "Email guest" : "WhatsApp guest";
    }
    if (sendModalTitle) {
        sendModalTitle.textContent = isEmail ? "Send via Email" : "Send via WhatsApp";
    }
    if (sendModalGuestInfo) {
        const destination = isEmail
            ? (booking.email || "their email address")
            : `+91 ${formatWhatsApp10(booking.whatsapp)}`;
        sendModalGuestInfo.textContent = isEmail
            ? `Choose what to send to ${booking.full_name || "this guest"} (${destination}):`
            : `Choose what to send to ${booking.full_name || "this guest"} (${destination}). WhatsApp will open with the message ready; press Send there.`;
    }

    sendModal.classList.add("active");
}

function closeSendOptionsModal() {
    if (sendModal) sendModal.classList.remove("active");
    currentSendBooking = null;
}

if (sendCancelBtn) {
    sendCancelBtn.addEventListener("click", closeSendOptionsModal);
}

if (sendModal) {
    sendModal.addEventListener("click", (e) => {
        if (e.target === sendModal) closeSendOptionsModal();
    });
}

async function ensureBookingTicketForSend(booking) {
    if (booking.ticket_number && booking.ticket_token) return booking;

    const res = await fetch(`/api/admin/bookings/${booking.id}/generate-ticket`, {
        method: "POST"
    });
    const data = await res.json();

    if (!res.ok) {
        throw new Error(data.message || "Unable to generate the e-ticket.");
    }

    if (data.booking) Object.assign(booking, data.booking);
    if (data.ticketNumber) booking.ticket_number = data.ticketNumber;
    if (data.ticketUrl) booking.ticket_url = data.ticketUrl;

    return booking;
}

function getWhatsAppBookingMessage(booking, type) {
    const isTicket = type === "ticket";
    const paymentStatus = isTicket ? "Completed" : getStatusDisplayText(booking.status);
    const nights = Number(booking.stay_days) > 0 ? Number(booking.stay_days) : 1;
    const stay = booking.checkin && booking.checkout
        ? `${booking.checkin} to ${booking.checkout} (${nights} night${nights === 1 ? "" : "s"})`
        : "Not applicable";
    const ticketUrl = booking.ticket_url
        || (booking.ticket_token ? `${window.location.origin}/t/${booking.ticket_token}` : "");

    return [
        `Hello ${booking.full_name || "Guest"},`,
        "",
        isTicket
            ? "Your Lords Sahyadri Resort entry e-ticket is ready. Here are your ticket details:"
            : "Your Lords Sahyadri Resort registration details are below.",
        "",
        `Guest: ${booking.full_name || "-"}`,
        `Booking reference: ${booking.ref_number || "-"}`,
        ...(isTicket ? [`Ticket number: ${booking.ticket_number || "-"}`, `Pass code: ${String(booking.ticket_number || "").slice(-5) || "-"}`] : []),
        `WhatsApp: +91 ${formatWhatsApp10(booking.whatsapp)}`,
        `Email: ${booking.email || "-"}`,
        `Date of birth / age: ${booking.dob || "-"} / ${booking.age || "-"} years`,
        `Anniversary: ${booking.anniversary || "Not provided"}`,
        `Package: ${getPackageDisplayName(booking.package) || "-"}`,
        `Stay: ${stay}`,
        `Total amount: INR ${Number(booking.total_amount || 0).toLocaleString("en-IN")}`,
        `Payment status: ${paymentStatus}`,
        ...(isTicket ? [] : ["Entry requires the official e-ticket issued after payment verification."]),
        "",
        "Event: 31 December 2026, 7:00 PM onwards",
        "Venue: Byrapura Village, Sagara Taluk, Shivamogga, Karnataka",
        "Contact: +91 73777 34777 / +91 90368 54888",
        "Website: sahyadriresort.com",
        "",
        "Warm regards,",
        "Lords Sahyadri Resort",
        ...(isTicket ? ["", "*OPEN YOUR E-TICKET*", ticketUrl || "Contact the resort for your e-ticket link."] : [])
    ].join("\n");
}

async function prepareWhatsAppMessage(type, booking) {
    const messageWindow = window.open("about:blank", "_blank");
    if (!messageWindow) {
        throw new Error("Please allow pop-ups for this site to open WhatsApp.");
    }

    let messageOpened = false;
    try {
        const target = type === "ticket"
            ? await ensureBookingTicketForSend(booking)
            : booking;
        const phoneNumber = formatWhatsApp10(target.whatsapp);
        if (!/^\d{10}$/.test(phoneNumber)) {
            throw new Error("This booking does not have a valid WhatsApp number.");
        }

        const whatsappUrl = `https://wa.me/91${phoneNumber}?text=${encodeURIComponent(getWhatsAppBookingMessage(target, type))}`;
        messageWindow.location.href = whatsappUrl;
        messageOpened = true;
        showToast(
            "The booking message is ready in WhatsApp. Press Send in the chat to deliver it.",
            "WhatsApp Ready",
            "success"
        );
        await loadBookings();
    } catch (error) {
        if (!messageOpened) messageWindow.close();
        throw error;
    }
}

async function sendGuestDocument(channel, type, booking) {
    if (channel === "whatsapp") {
        try {
            await prepareWhatsAppMessage(type, booking);
        } catch (error) {
            showCustomAlert({
                kicker: "Error",
                title: "WhatsApp Error",
                messageText: error.message || "Unable to prepare the WhatsApp message."
            });
        }
        return;
    }

    try {
        const target = type === "ticket"
            ? await ensureBookingTicketForSend(booking)
            : booking;
        const pdfBase64 = type === "ticket"
            ? await generateTicketPdf(target, false)
            : await generateRegistrationPdf(target, false);

        if (!pdfBase64) {
            throw new Error("The PDF could not be generated.");
        }

        const res = await fetch(`/api/admin/bookings/${target.id}/send-${channel}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type, pdfBase64 })
        });
        const data = await res.json();

        if (!res.ok) {
            throw new Error(data.message || "Unable to send this document.");
        }

        if (data.booking) Object.assign(booking, data.booking);
        if (data.ticketUrl) booking.ticket_url = data.ticketUrl;

        const documentLabel = type === "ticket"
            ? "E-Ticket"
            : "Registration Confirmation";

        showToast(
            `${documentLabel} PDF and details emailed to ${booking.email}.`,
            "Email Sent",
            "success"
        );

        await loadBookings();
    } catch (error) {
        showCustomAlert({
            kicker: "Error",
            title: "Email Error",
            messageText: error.message || "Unable to send this document."
        });
    }
}

async function handleSendChoice(type) {
    if (!currentSendBooking) return;

    const booking = currentSendBooking;
    const channel = currentSendChannel;
    closeSendOptionsModal();

    await sendGuestDocument(channel, type, booking);
}

if (sendRegBtn) {
    sendRegBtn.addEventListener("click", () => handleSendChoice("registration"));
}

if (sendTicketBtn) {
    sendTicketBtn.addEventListener("click", () => handleSendChoice("ticket"));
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
    const emailAddr = String(booking.email || "").trim();
    const hasPhone = waNumber && waNumber !== "-";

    const iconWa = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/></svg>';
    const iconCall = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
    const iconMail = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>';
    const iconDoc = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M12 18v-6"/><path d="m9 15 3 3 3-3"/></svg>';

    detailsModalContent.innerHTML = `
        <div class="details-summary">
            <div class="details-summary-top">
                <div class="details-summary-heading">
                    <p class="details-summary-label">Booking Reference</p>
                    <p class="details-summary-ref">${escapeHtml(booking.ref_number || "-")}</p>
                </div>
                <span class="status-pill ${statusClass}">${statusText}</span>
            </div>
            <p class="details-summary-guest">${escapeHtml(booking.full_name || "-")}</p>
        </div>

        <div class="details-quick-actions">
            ${hasPhone
                ? `<button class="quick-action quick-action-wa" type="button" id="detailsWhatsAppBtn">${iconWa}<span>WhatsApp</span></button>`
                : `<button class="quick-action quick-action-wa" type="button" disabled>${iconWa}<span>WhatsApp</span></button>`}
            ${hasPhone
                ? `<a class="quick-action quick-action-call" href="tel:+91${waNumber}">${iconCall}<span>Call</span></a>`
                : `<button class="quick-action quick-action-call" type="button" disabled>${iconCall}<span>Call</span></button>`}
            ${emailAddr
                ? `<button class="quick-action quick-action-mail" type="button" id="detailsEmailBtn">${iconMail}<span>Email</span></button>`
                : `<button class="quick-action quick-action-mail" type="button" disabled>${iconMail}<span>Email</span></button>`}
            <button class="quick-action quick-action-doc" type="button" id="detailsDownloadBtn">${iconDoc}<span>Documents</span></button>
        </div>

        <div class="details-section">
            <div class="details-section-head">
                <span class="details-section-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                </span>
                <h4>Guest Information</h4>
            </div>
            <div class="details-grid">
                <div class="details-item"><span class="details-label">Guest Name</span><span class="details-value">${escapeHtml(booking.full_name || "-")}</span></div>
                <div class="details-item"><span class="details-label">WhatsApp Number</span><span class="details-value">${hasPhone ? `<a class="details-link" href="https://wa.me/91${waNumber}" target="_blank" rel="noopener">${waNumber}</a>` : "-"}</span></div>
                <div class="details-item details-item-full"><span class="details-label">Email Address</span><span class="details-value">${emailAddr ? `<a class="details-link" href="mailto:${escapeHtml(emailAddr)}">${escapeHtml(emailAddr)}</a>` : "-"}</span></div>
                <div class="details-item"><span class="details-label">Date of Birth</span><span class="details-value">${formattedDob}</span></div>
                <div class="details-item"><span class="details-label">Age</span><span class="details-value">${booking.age ? `${booking.age} Years` : "-"}</span></div>
                <div class="details-item details-item-full"><span class="details-label">Anniversary Date</span><span class="details-value">${formatDateShort(booking.anniversary)}</span></div>
            </div>
        </div>

        <div class="details-section">
            <div class="details-section-head">
                <span class="details-section-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M9 12h6"/></svg>
                </span>
                <h4>Booking & Stay</h4>
            </div>
            <div class="details-grid">
                <div class="details-item"><span class="details-label">Selected Package</span><span class="details-value">${escapeHtml(pkgName)}</span></div>
                <div class="details-item"><span class="details-label">Stay Days</span><span class="details-value">${booking.checkin ? `${booking.stay_days || 1} Night(s)` : "Not Applicable"}</span></div>
                <div class="details-item details-item-full"><span class="details-label">Ticket Number</span><span class="details-value">${escapeHtml(booking.ticket_number || "Not Generated")}</span></div>
                ${booking.ticket_url ? `<div class="details-item details-item-full"><span class="details-label">E-Ticket Link</span><span class="details-value"><a class="details-link" href="${escapeHtml(booking.ticket_url)}" target="_blank" rel="noopener">Open guest e-ticket</a></span></div>` : ""}
                <div class="details-item details-item-full"><span class="details-label">Stay Duration</span><span class="details-value">${stayText}</span></div>
            </div>
        </div>

        <div class="details-section">
            <div class="details-section-head">
                <span class="details-section-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
                </span>
                <h4>Payment</h4>
            </div>
            <div class="details-grid">
                <div class="details-item"><span class="details-label">Total Amount</span><span class="details-value details-value-amount">${formatMoney(booking.total_amount)}</span></div>
                <div class="details-item"><span class="details-label">Payment Status</span><span class="details-value"><span class="status-pill ${statusClass}">${statusText}</span></span></div>
                <div class="details-item details-item-full details-meta"><span class="details-label">Registered On</span><span class="details-value">${booking.created_at ? new Date(booking.created_at).toLocaleString("en-IN") : "-"}</span></div>
            </div>
        </div>
    `;

    const detailsDownloadBtn = document.getElementById("detailsDownloadBtn");
    if (detailsDownloadBtn) {
        detailsDownloadBtn.addEventListener("click", () => {
            detailsModal.classList.remove("active");
            showDownloadOptionsModal(booking);
        });
    }

    const detailsWhatsAppBtn = document.getElementById("detailsWhatsAppBtn");
    if (detailsWhatsAppBtn) {
        detailsWhatsAppBtn.addEventListener("click", () => {
            detailsModal.classList.remove("active");
            showSendOptionsModal(booking, "whatsapp");
        });
    }

    const detailsEmailBtn = document.getElementById("detailsEmailBtn");
    if (detailsEmailBtn) {
        detailsEmailBtn.addEventListener("click", () => {
            detailsModal.classList.remove("active");
            showSendOptionsModal(booking, "email");
        });
    }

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

// Escape closes the guest details and download modals
document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (sendModal && sendModal.classList.contains("active")) {
        closeSendOptionsModal();
        return;
    }
    if (downloadModal && downloadModal.classList.contains("active")) {
        downloadModal.classList.remove("active");
        currentDownloadBooking = null;
        return;
    }
    if (detailsModal && detailsModal.classList.contains("active")) {
        detailsModal.classList.remove("active");
    }
});

// =========================================
// TAB NAVIGATION
// =========================================
const tabBtnDashboard = document.getElementById("tabBtnDashboard");
const tabBtnBookings = document.getElementById("tabBtnBookings");
const viewDashboard = document.getElementById("viewDashboard");
const viewBookings = document.getElementById("viewBookings");

function updateTopbarHeight() {
    const topbar = document.querySelector(".topbar");
    if (topbar) {
        document.documentElement.style.setProperty("--topbar-height", `${topbar.offsetHeight}px`);
    }
}
window.addEventListener("resize", updateTopbarHeight);
window.addEventListener("orientationchange", updateTopbarHeight);
updateTopbarHeight();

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
    updateTopbarHeight();
}

if (tabBtnDashboard) tabBtnDashboard.addEventListener("click", () => switchTab("dashboard"));
if (tabBtnBookings) tabBtnBookings.addEventListener("click", () => switchTab("bookings"));

function initTabNavigation() {
    const tabs = [tabBtnDashboard, tabBtnBookings].filter(Boolean);
    tabs.forEach((tab, index) => {
        tab.addEventListener("keydown", (e) => {
            if (e.key === "ArrowRight") {
                e.preventDefault();
                const nextTab = tabs[(index + 1) % tabs.length];
                nextTab.focus();
                nextTab.click();
            } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                const prevTab = tabs[(index - 1 + tabs.length) % tabs.length];
                prevTab.focus();
                prevTab.click();
            }
        });
    });
}
initTabNavigation();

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

    const totalRevenue = amountCollected + amountPending;
    setEl("statTotalRevenue", formatMoney(totalRevenue));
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
    const numericColumns = new Set(["id", "total_amount", "stay_days", "age"]);
    list.sort((a, b) => {
        let valA = a[sortColumn] ?? "";
        let valB = b[sortColumn] ?? "";

        if (numericColumns.has(sortColumn)) {
            const numA = Number(valA) || 0;
            const numB = Number(valB) || 0;
            return sortDirection === "asc" ? numA - numB : numB - numA;
        }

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
    syncMobileSortControl();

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
            <td class="td-ref" data-label="Ref No."><strong>${refHtml}</strong></td>
            <td class="td-guest" data-label="Guest">${nameHtml}</td>
            <td class="td-whatsapp" data-label="WhatsApp">${phoneHtml}</td>
            <td class="td-email" data-label="Email">${emailHtml}</td>
            <td class="td-package" data-label="Package">${pkgDisplay}</td>
            <td class="td-stay" data-label="Stay">${stayText}</td>
            <td class="td-checkin" data-label="Check-in">${formattedCheckin}</td>
            <td class="td-checkout" data-label="Check-out">${formattedCheckout}</td>
            <td class="td-amount" data-label="Amount"><strong>${formatMoney(booking.total_amount)}</strong></td>
            <td class="td-status" data-label="Payment"><span class="status-pill ${statusClass}">${statusText}</span></td>
            <td class="td-ticket${booking.ticket_number ? " has-ticket" : ""}" data-label="Ticket No.">${ticketHtml}</td>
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
        waBtn.title = "Send registration confirmation or e-ticket via WhatsApp";
        waBtn.setAttribute("aria-label", "Send via WhatsApp");
        waBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/></svg>';
        waBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            showSendOptionsModal(booking, "whatsapp");
        });
        btnGroup.appendChild(waBtn);

        // Action 4: Send Email
        const emailBtn = document.createElement("button");
        emailBtn.className = "act-btn email";
        emailBtn.title = booking.email ? "Send registration confirmation or e-ticket via email" : "No email provided";
        emailBtn.setAttribute("aria-label", "Send via email");
        emailBtn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h16v16H4z" fill="none" stroke="none"/><path d="m4 6 8 7 8-7"/><rect x="3" y="5" width="18" height="14" rx="2"/></svg>';
        emailBtn.disabled = !booking.email;
        emailBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            showSendOptionsModal(booking, "email");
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

function updateFilterBadge() {
    const activeBadge = document.getElementById("activeFiltersBadge");
    const toggleBtn = document.getElementById("toggleFiltersBtn");
    let activeCount = 0;
    if (selectedPackageFilter && selectedPackageFilter !== "ALL") activeCount++;
    if (selectedStatusFilter && selectedStatusFilter !== "ALL") activeCount++;
    if (selectedTicketFilter && selectedTicketFilter !== "ALL") activeCount++;

    if (activeBadge) {
        if (activeCount > 0) {
            activeBadge.textContent = activeCount;
            activeBadge.style.display = "inline-flex";
        } else {
            activeBadge.style.display = "none";
        }
    }
    if (toggleBtn) {
        if (activeCount > 0) {
            toggleBtn.classList.add("has-active-filters");
        } else {
            toggleBtn.classList.remove("has-active-filters");
        }
    }
}

function initFilterCollapsible() {
    const toggleBtn = document.getElementById("toggleFiltersBtn");
    const collapsible = document.getElementById("filtersCollapsible");
    if (!toggleBtn || !collapsible) return;

    const isSmallScreen = window.innerWidth < 768;
    const savedState = localStorage.getItem("admin_filters_collapsed");

    // By default on mobile, start collapsed if no active filter and no explicit user choice
    let isCollapsed = false;
    if (savedState !== null) {
        isCollapsed = savedState === "true";
    } else if (isSmallScreen) {
        isCollapsed = true;
    }

    function setCollapsedState(collapsed) {
        if (collapsed) {
            collapsible.classList.add("collapsed");
            toggleBtn.setAttribute("aria-expanded", "false");
        } else {
            collapsible.classList.remove("collapsed");
            toggleBtn.setAttribute("aria-expanded", "true");
        }
        collapsible.inert = collapsed;
        collapsible.setAttribute("aria-hidden", collapsed ? "true" : "false");
    }

    setCollapsedState(isCollapsed);
    updateFilterBadge();

    toggleBtn.addEventListener("click", () => {
        const currentlyCollapsed = collapsible.classList.contains("collapsed");
        const nextState = !currentlyCollapsed;
        setCollapsedState(nextState);
        localStorage.setItem("admin_filters_collapsed", String(nextState));
    });
}

const filterPkg = document.getElementById("filterPackage");
if (filterPkg) {
    filterPkg.addEventListener("change", (e) => {
        selectedPackageFilter = e.target.value;
        currentPage = 1;
        renderTable();
        updateFilterBadge();
    });
}

const filterStat = document.getElementById("filterStatus");
if (filterStat) {
    filterStat.addEventListener("change", (e) => {
        selectedStatusFilter = e.target.value;
        currentPage = 1;
        renderTable();
        updateFilterBadge();
    });
}

const filterTkt = document.getElementById("filterTicket");
if (filterTkt) {
    filterTkt.addEventListener("change", (e) => {
        selectedTicketFilter = e.target.value;
        currentPage = 1;
        renderTable();
        updateFilterBadge();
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

// Mobile sort control
const mobileSortSel = document.getElementById("mobileSortSelect");
if (mobileSortSel) {
    mobileSortSel.addEventListener("change", (e) => {
        const [col, dir] = String(e.target.value).split(":");
        if (!col || !dir) return;
        sortColumn = col;
        sortDirection = dir;
        currentPage = 1;
        updateSortIcons();
        renderTable();
    });
}

function syncMobileSortControl() {
    if (!mobileSortSel) return;
    const value = `${sortColumn}:${sortDirection}`;
    const hasOption = Array.from(mobileSortSel.options).some(opt => opt.value === value);
    if (!hasOption) return;
    mobileSortSel.value = value;
    const wrapper = mobileSortSel.closest(".custom-select");
    if (wrapper) {
        const label = wrapper.querySelector(".custom-select-label");
        const selected = mobileSortSel.options[mobileSortSel.selectedIndex];
        if (label && selected) label.textContent = selected.textContent;
    }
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

const saveAllPkgBtn = document.getElementById("saveAllPackagesBtn");
if (saveAllPkgBtn) {
    saveAllPkgBtn.addEventListener("click", () => { saveAllPackages(); });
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
            `;

            grid.appendChild(card);
        });
    } catch (err) {
        grid.innerHTML = `<p class="empty-state-inline error">Error loading package configuration: ${escapeHtml(err.message || "Unknown error")}</p>`;
    }
}

async function saveAllPackages() {
    const saveBtn = document.getElementById("saveAllPackagesBtn");
    const saveBtnLabel = saveBtn ? saveBtn.querySelector("span") : null;
    const updates = [];
    const errors = [];

    packages.forEach(pkg => {
        const pkgCode = String(pkg.code || "");
        const nameInput = document.getElementById(`pkg_name_${pkgCode}`);
        const priceInput = document.getElementById(`pkg_price_${pkgCode}`);
        const descInput = document.getElementById(`pkg_desc_${pkgCode}`);
        if (!nameInput || !priceInput || !descInput) return;

        const name = nameInput.value.trim();
        const price = Number(priceInput.value);
        const description = descInput.value.trim();
        const originalName = String(pkg.name || "");
        const originalPrice = Number(pkg.price || 0);
        const originalDesc = String(pkg.description || "");

        if (name === originalName && price === originalPrice && description === originalDesc) return;

        if (!name) {
            errors.push(`"${originalName || pkgCode}" needs a package name.`);
            return;
        }
        if (!Number.isInteger(price) || price <= 0) {
            errors.push(`"${name}" needs a valid price greater than zero.`);
            return;
        }

        updates.push({ code: pkgCode, name, price, description });
    });

    if (errors.length) {
        showCustomAlert({ title: "Invalid Package Details", messageText: errors.join(" "), kicker: "Validation Error" });
        return;
    }

    if (!updates.length) {
        showToast("No package changes to save.", "Nothing to Save", "info");
        return;
    }

    const count = updates.length;
    showConfirmationModal({
        title: "Save Package Changes",
        messageText: `Save changes to ${count} package${count === 1 ? "" : "s"}? Guest pricing updates immediately after saving.`,
        confirmText: "Save All Changes",
        onConfirm: async () => {
            if (saveBtn) saveBtn.disabled = true;
            if (saveBtnLabel) saveBtnLabel.textContent = "Saving...";
            try {
                const res = await fetch("/api/admin/packages", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ packages: updates })
                });
                const resData = await res.json();
                if (!res.ok) throw new Error(resData.message || "Failed to save package changes.");
                showToast(resData.message || "Package changes saved.", "Packages Updated", "success");
                await loadPackagesConfig();
            } catch (err) {
                showCustomAlert({ title: "Save Error", messageText: err.message || "Unable to save package settings.", kicker: "Error" });
            } finally {
                if (saveBtn) saveBtn.disabled = false;
                if (saveBtnLabel) saveBtnLabel.textContent = "Save All Changes";
            }
        }
    });
}

// =========================================
// PDF GENERATION (REGISTRATION & E-TICKET)
// =========================================
async function generateRegistrationPdf(booking, download = true) {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        if (!download) throw new Error("PDF generator library failed to load.");
        showCustomAlert({ title: "PDF Error", messageText: "PDF generator library failed to load.", kicker: "Error" });
        return null;
    }

    try {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        const margin = 12;
        const contentWidth = pageWidth - margin * 2;
        const gold = [184, 134, 11];
        const goldSoft = [234, 197, 108];
        const navy = [15, 23, 42];
        const ink = [31, 41, 55];
        const muted = [100, 116, 139];
        const cream = [253, 251, 247];
        const line = [232, 224, 206];

        doc.setFillColor(...cream);
        doc.rect(0, 0, pageWidth, pageHeight, "F");
        doc.setDrawColor(...gold);
        doc.setLineWidth(1);
        doc.rect(5, 5, pageWidth - 10, pageHeight - 10);
        doc.setLineWidth(0.3);
        doc.rect(7, 7, pageWidth - 14, pageHeight - 14);

        doc.setFillColor(...navy);
        doc.rect(margin, margin, contentWidth, 52, "F");
        doc.setFillColor(...goldSoft);
        doc.rect(margin, margin + 50.4, contentWidth, 1.6, "F");

        if (preloadedLogoBase64) {
            try {
                doc.setFillColor(255, 255, 255);
                doc.roundedRect(margin + 5, margin + 6, 26, 26, 3, 3, "F");
                doc.addImage(preloadedLogoBase64, "JPEG", margin + 7, margin + 8, 22, 22);
            } catch (err) {
                console.warn("Could not render resort logo in registration PDF:", err);
            }
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(15);
        doc.setTextColor(...goldSoft);
        doc.text("LORDS SAHYADRI RESORT", margin + 36, margin + 14);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.2);
        doc.setTextColor(255, 255, 255);
        doc.text("NEW YEAR'S EVE GALA CELEBRATION 2027", margin + 36, margin + 20.5);
        doc.setFontSize(7.4);
        doc.setTextColor(203, 213, 225);
        doc.text("31 December 2026  ·  7:00 PM onwards  ·  Byrapura, Shivamogga", margin + 36, margin + 26.5);

        doc.setFillColor(...goldSoft);
        doc.roundedRect(pageWidth - margin - 48, margin + 7, 43, 10, 2.5, 2.5, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.6);
        doc.setTextColor(...navy);
        doc.text("BOOKING CONFIRMATION", pageWidth - margin - 26.5, margin + 13.2, { align: "center" });

        const guestName = String(booking.full_name || "Guest");
        let nameSize = 20;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(nameSize);
        while (doc.getTextWidth(guestName) > 104 && nameSize > 11) {
            nameSize -= 1;
            doc.setFontSize(nameSize);
        }
        doc.setTextColor(255, 255, 255);
        doc.text(guestName, margin + 5, margin + 43);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.4);
        doc.setTextColor(...goldSoft);
        doc.text("YOUR RESERVATION DETAILS", margin + 5, margin + 49);

        const statusText = getStatusDisplayText(booking.status);
        const statusLabel = `PAYMENT ${statusText.toUpperCase()}`;
        const statusFill = statusText === "Completed" ? [226, 242, 232] : [255, 244, 220];
        const statusColor = statusText === "Completed" ? [36, 105, 66] : [128, 93, 34];
        const yHero = margin + 60;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(...gold);
        doc.setLineWidth(0.6);
        doc.roundedRect(margin, yHero, contentWidth, 30, 4, 4, "FD");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.8);
        doc.setTextColor(...muted);
        doc.text("BOOKING REFERENCE", margin + 6, yHero + 7);
        const reference = String(booking.ref_number || "-");
        let referenceSize = 13;
        doc.setFontSize(referenceSize);
        while (doc.getTextWidth(reference) > 100 && referenceSize > 9) {
            referenceSize -= 1;
            doc.setFontSize(referenceSize);
        }
        doc.setTextColor(...ink);
        doc.text(reference, margin + 6, yHero + 19);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7);
        doc.setTextColor(...muted);
        const registeredText = booking.created_at
            ? new Date(booking.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
            : new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
        doc.text(`REGISTERED  ${registeredText}`, margin + 6, yHero + 25);

        const statusWidth = 54;
        doc.setFillColor(...statusFill);
        doc.roundedRect(pageWidth - margin - statusWidth - 6, yHero + 6, statusWidth, 16, 3, 3, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7);
        doc.setTextColor(...statusColor);
        doc.text(statusLabel, pageWidth - margin - statusWidth / 2 - 6, yHero + 15.5, { align: "center" });

        const gridY = yHero + 37;
        const cardW = (contentWidth - 6) / 2;
        const cardH = 17;
        const cardGap = 4;
        const guestFields = [
            ["GUEST NAME", booking.full_name || "-"],
            ["WHATSAPP", `+91 ${formatWhatsApp10(booking.whatsapp)}`],
            ["EMAIL", booking.email || "-"],
            ["DATE OF BIRTH / AGE", `${formatDateShort(booking.dob)}  |  ${booking.age || "-"} years`],
            ["ANNIVERSARY", formatDateShort(booking.anniversary)]
        ];
        guestFields.forEach(([label, val], idx) => {
            const col = idx % 2;
            const row = Math.floor(idx / 2);
            const x = margin + col * (cardW + 6);
            const y = gridY + row * (cardH + cardGap);
            doc.setFillColor(255, 255, 255);
            doc.setDrawColor(...line);
            doc.setLineWidth(0.3);
            doc.roundedRect(x, y, cardW, cardH, 2.5, 2.5, "FD");
            doc.setFont("helvetica", "bold");
            doc.setFontSize(6.4);
            doc.setTextColor(...muted);
            doc.text(label, x + 4.5, y + 5.3);
            doc.setFont("helvetica", "normal");
            doc.setFontSize(8.2);
            doc.setTextColor(...ink);
            const lines = doc.splitTextToSize(String(val || "-"), cardW - 9).slice(0, 2);
            lines.forEach((textLine, lineIndex) => {
                doc.text(textLine, x + 4.5, y + 11.5 + lineIndex * 3.5);
            });
        });

        const yPackage = gridY + 3 * (cardH + cardGap) + 1;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(...gold);
        doc.setLineWidth(0.4);
        doc.roundedRect(margin, yPackage, contentWidth, 38, 3, 3, "FD");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.3);
        doc.setTextColor(...navy);
        doc.text("PACKAGE & STAY", margin + 5, yPackage + 8);
        doc.setDrawColor(...line);
        doc.line(margin + 5, yPackage + 11, pageWidth - margin - 5, yPackage + 11);

        const packageX = margin + 5;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(9.4);
        doc.setTextColor(...ink);
        const packageLines = doc.splitTextToSize(String(getPackageDisplayName(booking.package) || "-"), 112).slice(0, 1);
        doc.text(packageLines, packageX, yPackage + 20);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.4);
        doc.setTextColor(...muted);
        const stayText = booking.checkin
            ? `Stay: ${formatDateShort(booking.checkin)} to ${formatDateShort(booking.checkout)}  |  ${booking.stay_days || 1} night(s)`
            : "Stay: Day entry (no stay)";
        doc.text(doc.splitTextToSize(stayText, 112).slice(0, 1), packageX, yPackage + 29);

        const amountX = pageWidth - margin - 61;
        doc.setFillColor(...navy);
        doc.setDrawColor(...gold);
        doc.setLineWidth(0.35);
        doc.roundedRect(amountX, yPackage + 9, 55, 24, 2.5, 2.5, "FD");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.5);
        doc.setTextColor(...goldSoft);
        doc.text("TOTAL AMOUNT", amountX + 27.5, yPackage + 16, { align: "center" });
        doc.setFontSize(12.5);
        doc.setTextColor(255, 255, 255);
        doc.text(`INR ${Number(booking.total_amount || 0).toLocaleString("en-IN")}`, amountX + 27.5, yPackage + 27, { align: "center" });

        const yNotice = yPackage + 45;
        const noticeWidth = 120;
        doc.setFillColor(255, 248, 234);
        doc.setDrawColor(239, 222, 185);
        doc.roundedRect(margin, yNotice, noticeWidth, 29, 2.5, 2.5, "FD");
        doc.setFillColor(...goldSoft);
        doc.rect(margin, yNotice, 1.5, 29, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.2);
        doc.setTextColor(119, 83, 25);
        doc.text("IMPORTANT", margin + 6, yNotice + 7);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.2);
        doc.setTextColor(91, 73, 43);
        doc.text(doc.splitTextToSize(
            "This confirms your registration only, not entry. Your official e-ticket is issued after payment verification.",
            noticeWidth - 12
        ).slice(0, 2), margin + 6, yNotice + 13);

        const qrCardX = margin + 126;
        const qrCardWidth = contentWidth - 126;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(...gold);
        doc.setLineWidth(0.4);
        doc.roundedRect(qrCardX, yNotice, qrCardWidth, 29, 2.5, 2.5, "FD");
        if (preloadedQrBase64) {
            try {
                doc.addImage(preloadedQrBase64, "PNG", qrCardX + 3, yNotice + 3.5, 22, 22);
            } catch (err) {
                console.warn("Could not render resort website QR code in registration PDF:", err);
            }
        }
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.3);
        doc.setTextColor(...navy);
        doc.text("VISIT OUR SITE", qrCardX + 28, yNotice + 9);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(5.8);
        doc.setTextColor(...muted);
        doc.text("sahyadriresort.com", qrCardX + 28, yNotice + 16);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(5.5);
        doc.setTextColor(...gold);
        doc.text("SCAN TO EXPLORE", qrCardX + 28, yNotice + 23);
        doc.link(qrCardX + 27, yNotice + 5, qrCardWidth - 29, 19, { url: "https://sahyadriresort.com" });

        const yContact = yNotice + 36;
        doc.setFillColor(...navy);
        doc.roundedRect(margin, yContact, contentWidth, 28, 3, 3, "F");
        doc.setFillColor(...goldSoft);
        doc.rect(margin, yContact, 1.6, 28, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8);
        doc.setTextColor(...goldSoft);
        doc.text("VENUE & GUEST SUPPORT", margin + 7, yContact + 7);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(6.6);
        doc.setTextColor(255, 255, 255);
        doc.text("Lords Sahyadri Resort, Byrapura Village, Sagara Taluk, Shivamogga, Karnataka 577412", margin + 7, yContact + 14);
        doc.text("Call / WhatsApp: +91 73777 34777  ·  +91 90368 54888  ·  gmlsrs@lordshotels.com", margin + 7, yContact + 20);
        doc.setFont("helvetica", "bold");
        doc.setTextColor(...goldSoft);
        doc.text("31 DEC 2026  ·  7:00 PM ONWARDS  ·  sahyadriresort.com", margin + 7, yContact + 26);

        doc.setDrawColor(...line);
        doc.line(margin, pageHeight - 12, pageWidth - margin, pageHeight - 12);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(6.7);
        doc.setTextColor(...muted);
        doc.text("Keep this confirmation for your records. Entry requires your official e-ticket.", pageWidth / 2, pageHeight - 8, { align: "center" });

        const fileName = `Registration_Confirmation_${booking.ref_number || "LSR"}.pdf`;
        if (download) {
            doc.save(fileName);
            showToast("Registration Confirmation PDF downloaded.", "PDF Ready", "success");
            return null;
        }
        return doc.output("datauristring").split(",")[1];
    } catch (err) {
        if (!download) throw err;
        showCustomAlert({ title: "PDF Error", messageText: err.message || "Failed to generate PDF.", kicker: "Error" });
        return null;
    }
}

// E-TICKET PDF (attractive, branded, minimal fields as requested)
async function generateTicketPdf(booking, download = true) {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        if (!download) throw new Error("PDF generator library failed to load.");
        showCustomAlert({ title: "PDF Error", messageText: "PDF generator library failed to load.", kicker: "Error" });
        return null;
    }

    try {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ orientation: "p", unit: "mm", format: "a4" });
        const pageWidth = doc.internal.pageSize.getWidth();
        const pageHeight = doc.internal.pageSize.getHeight();
        const margin = 12;
        const contentWidth = pageWidth - margin * 2;

        const gold = [184, 134, 11];
        const goldSoft = [234, 197, 108];
        const navy = [15, 23, 42];
        const ink = [31, 41, 55];
        const muted = [100, 116, 139];
        const cream = [253, 251, 247];
        const line = [232, 224, 206];

        const fullTicketNum = booking.ticket_number || `LSR-TKT-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
        const passCode = String(fullTicketNum).slice(-5);
        const ticketUrl = booking.ticket_url
            || (booking.ticket_token ? `${window.location.origin}/t/${booking.ticket_token}` : "");
        const ticketQr = ticketUrl ? createQrPngDataUrl(ticketUrl, 640) : null;
        const qrImage = ticketQr || preloadedQrBase64;

        // Page background + outer frame
        doc.setFillColor(...cream);
        doc.rect(0, 0, pageWidth, pageHeight, "F");
        doc.setDrawColor(...gold);
        doc.setLineWidth(1);
        doc.rect(5, 5, pageWidth - 10, pageHeight - 10);
        doc.setLineWidth(0.3);
        doc.rect(7, 7, pageWidth - 14, pageHeight - 14);

        // Header band
        doc.setFillColor(...navy);
        doc.rect(margin, margin, contentWidth, 52, "F");
        doc.setFillColor(212, 175, 55);
        doc.rect(margin, margin + 50.4, contentWidth, 1.6, "F");

        if (preloadedLogoBase64) {
            try {
                doc.setFillColor(255, 255, 255);
                doc.roundedRect(margin + 5, margin + 6, 26, 26, 3, 3, "F");
                doc.addImage(preloadedLogoBase64, "JPEG", margin + 7, margin + 8, 22, 22);
            } catch (e) {}
        }

        doc.setFont("helvetica", "bold");
        doc.setFontSize(15);
        doc.setTextColor(...goldSoft);
        doc.text("LORDS SAHYADRI RESORT", margin + 36, margin + 14);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(8.2);
        doc.setTextColor(255, 255, 255);
        doc.text("NEW YEAR'S EVE GALA CELEBRATION 2027", margin + 36, margin + 20.5);

        doc.setFontSize(7.4);
        doc.setTextColor(203, 213, 225);
        doc.text("31 December 2026  ·  7:00 PM onwards  ·  Byrapura, Shivamogga", margin + 36, margin + 26.5);

        // Entry pass pill
        doc.setFillColor(...goldSoft);
        doc.roundedRect(pageWidth - margin - 43, margin + 7, 38, 10, 2.5, 2.5, "F");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(7);
        doc.setTextColor(...navy);
        doc.text("ENTRY E-TICKET", pageWidth - margin - 24, margin + 13.2, { align: "center" });

        // Guest name
        const guestName = String(booking.full_name || "Guest");
        let nameSize = 20;
        doc.setFont("helvetica", "bold");
        doc.setFontSize(nameSize);
        while (doc.getTextWidth(guestName) > 104 && nameSize > 11) {
            nameSize -= 1;
            doc.setFontSize(nameSize);
        }
        doc.setTextColor(255, 255, 255);
        doc.text(guestName, margin + 5, margin + 43);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.4);
        doc.setTextColor(...goldSoft);
        doc.text(`Booking Reference  ${booking.ref_number || "-"}`, margin + 5, margin + 49);

        // Ticket hero: number + pass code
        const yHero = margin + 60;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(...gold);
        doc.setLineWidth(0.6);
        doc.roundedRect(margin, yHero, contentWidth, 30, 4, 4, "FD");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.8);
        doc.setTextColor(...muted);
        doc.text("TICKET NUMBER", margin + 6, yHero + 6.5);

        doc.setFontSize(13);
        doc.setTextColor(...ink);
        doc.text(fullTicketNum, margin + 6, yHero + 14.5);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(6.8);
        doc.setTextColor(...muted);
        doc.text("ISSUED", margin + 6, yHero + 22);
        const issuedText = booking.payment_collected_at
            ? formatDateShort(String(booking.payment_collected_at).slice(0, 10))
            : formatDateShort(new Date().toISOString().slice(0, 10));
        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.6);
        doc.setTextColor(...ink);
        doc.text(issuedText, margin + 6, yHero + 27);

        // Pass code badge
        const badgeW = 54;
        const badgeX = pageWidth - margin - badgeW - 6;
        doc.setFillColor(...navy);
        doc.roundedRect(badgeX, yHero + 5, badgeW, 20, 3, 3, "F");
        doc.setDrawColor(...goldSoft);
        doc.setLineWidth(0.5);
        doc.roundedRect(badgeX, yHero + 5, badgeW, 20, 3, 3, "S");
        doc.setFont("helvetica", "bold");
        doc.setFontSize(6.6);
        doc.setTextColor(...goldSoft);
        doc.text("PASS CODE", badgeX + badgeW / 2, yHero + 11, { align: "center" });
        doc.setFontSize(15);
        doc.setTextColor(255, 255, 255);
        doc.text(passCode, badgeX + badgeW / 2, yHero + 20.5, { align: "center" });

        // 2 x 2 detail cards
        const cardW = (contentWidth - 6) / 2;
        const cardH = 19;
        const gridY = yHero + 36;
        const detailCards = [
            ["PACKAGE", getPackageDisplayName(booking.package)],
            ["AMOUNT", `INR ${Number(booking.total_amount || 0).toLocaleString("en-IN")}`],
            [
                "STAY",
                booking.checkin
                    ? `${formatDateShort(booking.checkin)} – ${formatDateShort(booking.checkout)}`
                    : "Day entry (no stay)"
            ],
            ["PAYMENT STATUS", booking.status || "Confirmed"]
        ];

        detailCards.forEach(([label, value], index) => {
            const col = index % 2;
            const row = Math.floor(index / 2);
            const x = margin + col * (cardW + 6);
            const y = gridY + row * (cardH + 5);

            doc.setFillColor(255, 255, 255);
            doc.setDrawColor(...line);
            doc.setLineWidth(0.3);
            doc.roundedRect(x, y, cardW, cardH, 2.5, 2.5, "FD");

            doc.setFont("helvetica", "bold");
            doc.setFontSize(6.4);
            doc.setTextColor(...muted);
            doc.text(label, x + 4.5, y + 6);

            doc.setFontSize(9.4);
            doc.setTextColor(...ink);
            const lines = doc.splitTextToSize(String(value), cardW - 9).slice(0, 2);
            lines.forEach((textLine, lineIndex) => {
                doc.text(textLine, x + 4.5, y + 12.5 + lineIndex * 4.2);
            });
        });

        // QR + link panel
        const yQr = gridY + cardH * 2 + 10;
        const qrPanelH = 54;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(...gold);
        doc.setLineWidth(0.5);
        doc.roundedRect(margin, yQr, contentWidth, qrPanelH, 3.5, 3.5, "FD");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.6);
        doc.setTextColor(122, 90, 18);
        doc.text(ticketUrl ? "SCAN TO VERIFY THIS E-TICKET" : "RESORT WEBSITE", margin + 5, yQr + 8);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.6);
        doc.setTextColor(...ink);
        const qrNotes = [
            "Open the secure e-ticket link below on your phone.",
            "Our team will scan the QR code at the entrance.",
            "Carry a valid photo ID along with this pass."
        ];
        qrNotes.forEach((note, index) => {
            doc.text(`•  ${note}`, margin + 5, yQr + 15 + index * 5.2);
        });

        if (ticketUrl) {
            doc.setFont("helvetica", "bold");
            doc.setFontSize(6.4);
            doc.setTextColor(...muted);
            doc.text("E-TICKET LINK", margin + 5, yQr + 36);

            doc.setFont("helvetica", "normal");
            doc.setFontSize(7);
            doc.setTextColor(37, 99, 235);
            const linkLines = doc.splitTextToSize(ticketUrl, 118).slice(0, 2);
            linkLines.forEach((textLine, index) => {
                doc.text(textLine, margin + 5, yQr + 41 + index * 3.8);
            });
            doc.link(margin + 4, yQr + 36.5, 120, 10, { url: ticketUrl });
        } else {
            doc.setFont("helvetica", "normal");
            doc.setFontSize(7);
            doc.setTextColor(...muted);
            doc.text("Ticket link available in the admin dashboard.", margin + 5, yQr + 41);
        }

        if (preloadedQrBase64 || ticketQr) {
            try {
                // Prefer the unique ticket QR; fall back to the resort website QR.
                const qrImageData = qrImage;
                const qrSize = 40;
                const qrX = pageWidth - margin - qrSize - 6;
                const qrY = yQr + 7;
                doc.setFillColor(255, 255, 255);
                doc.setDrawColor(...line);
                doc.setLineWidth(0.3);
                doc.roundedRect(qrX - 2, qrY - 2, qrSize + 4, qrSize + 4, 2, 2, "FD");
                doc.addImage(qrImageData, "PNG", qrX, qrY, qrSize, qrSize);
            } catch (e) {}
        }

        // Contact / venue band
        const yContact = yQr + qrPanelH + 8;
        doc.setFillColor(...navy);
        doc.roundedRect(margin, yContact, contentWidth, 36, 3, 3, "F");
        doc.setFillColor(...goldSoft);
        doc.rect(margin, yContact, 1.6, 36, "F");

        doc.setFont("helvetica", "bold");
        doc.setFontSize(8.4);
        doc.setTextColor(...goldSoft);
        doc.text("VENUE & GUEST SUPPORT", margin + 7, yContact + 8);

        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.8);
        doc.setTextColor(255, 255, 255);
        doc.text("Lords Sahyadri Resort, Byrapura Village, Sagara Taluk, Shivamogga, Karnataka 577412", margin + 7, yContact + 15);
        doc.text("Call / WhatsApp: +91 73777 34777  ·  +91 90368 54888", margin + 7, yContact + 21);
        doc.text("gmlsrs@lordshotels.com  ·  sahyadriresort.com", margin + 7, yContact + 27);

        doc.setFont("helvetica", "bold");
        doc.setFontSize(7.4);
        doc.setTextColor(...goldSoft);
        doc.text("31 DEC 2026  ·  7:00 PM ONWARDS", margin + 7, yContact + 33);

        // Footer
        doc.setFont("helvetica", "normal");
        doc.setFontSize(7.2);
        doc.setTextColor(...muted);
        doc.text(
            "This pass is valid for the registered guest and package only. Non-transferable. Please carry a valid photo ID.",
            pageWidth / 2,
            pageHeight - 10,
            { align: "center" }
        );

        if (download) {
            doc.save(`E_Ticket_${fullTicketNum}.pdf`);
            showToast("E-Ticket PDF downloaded successfully.", "Ticket Downloaded", "success");
            return null;
        }
        return doc.output("datauristring").split(",")[1];
    } catch (err) {
        if (!download) throw err;
        showCustomAlert({ title: "PDF Error", messageText: err.message || "Failed to generate E-Ticket PDF.", kicker: "Error" });
        return null;
    }
}
// Initial Kickoff
enhanceAllSelects();
initFilterCollapsible();
loadPackagesConfig();
loadBookings();
initLiveEvents();

// Lock background scroll while any modal is open
const adminModalOverlays = Array.from(document.querySelectorAll(".admin-modal-overlay"));
function syncBodyModalState() {
    const anyOpen = adminModalOverlays.some(overlay => overlay.classList.contains("active"));
    document.body.classList.toggle("modal-open", anyOpen);
}
adminModalOverlays.forEach(overlay => {
    new MutationObserver(syncBodyModalState).observe(overlay, { attributes: true, attributeFilter: ["class"] });
});
syncBodyModalState();






