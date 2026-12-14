
require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const ExcelJS = require("exceljs");
const nodemailer = require("nodemailer");

const app = express();
const PORT = process.env.PORT || 3000;

// Require credentials before starting the server
if (
    !process.env.ADMIN_USERNAME ||
    !process.env.ADMIN_PASSWORD_HASH ||
    !process.env.SESSION_SECRET
) {
    throw new Error("Missing admin credentials or session secret in .env");
}

// Database
const databaseFolder = path.join(__dirname, "database");
fs.mkdirSync(databaseFolder, { recursive: true });

const db = new Database(
    path.join(databaseFolder, "booking.db")
);

db.pragma("journal_mode = WAL");

db.exec(`
    CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        whatsapp TEXT NOT NULL,
        age INTEGER NOT NULL,
        dob TEXT NOT NULL,
        anniversary TEXT,
        package TEXT NOT NULL,
        checkin TEXT,
        checkout TEXT,
        stay_days INTEGER NOT NULL DEFAULT 0,
        total_amount INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'New',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
`);

// Add reference column if upgrading an earlier database
const existingColumns = db.prepare(
    "PRAGMA table_info(bookings)"
).all().map(column => column.name);

if (!existingColumns.includes("ref_number")) {
    db.exec("ALTER TABLE bookings ADD COLUMN ref_number TEXT");
}

if (!existingColumns.includes("email")) {
    db.exec("ALTER TABLE bookings ADD COLUMN email TEXT");
}

// Packages table for configurable package names & prices
db.exec(`
    CREATE TABLE IF NOT EXISTS packages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        price INTEGER NOT NULL,
        description TEXT,
        has_stay INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0
    );
`);

const packageCount = db.prepare("SELECT COUNT(*) AS count FROM packages").get().count;
if (packageCount === 0) {
    const insertPackage = db.prepare(`
        INSERT INTO packages (code, name, price, description, has_stay, sort_order)
        VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertPackage.run("stag", "Stag Entry", 2999, "Single entry, lavish gala dinner & live DJ entertainment", 0, 1);
    insertPackage.run("couple", "Couple Entry", 5499, "Couple entry, lavish gala buffet & live DJ celebration", 0, 2);
    insertPackage.run("couple_stay", "Couple with Stay", 10999, "Couple entry, luxury room stay, gala dinner & breakfast", 1, 3);
}

// Helper to generate a unique random 5-digit booking reference number (e.g. LSR-2026-84920)
function generateRandomRefNumber(year = new Date().getFullYear()) {
    const checkStmt = db.prepare("SELECT 1 FROM bookings WHERE ref_number = ?");
    while (true) {
        const randomDigits = Math.floor(10000 + Math.random() * 90000);
        const ref = `LSR-${year}-${randomDigits}`;
        if (!checkStmt.get(ref)) {
            return ref;
        }
    }
}

// Give older records reference numbers
const oldBookings = db.prepare(`
    SELECT id FROM bookings
    WHERE ref_number IS NULL OR ref_number = ''
`).all();

const updateOldReference = db.prepare(`
    UPDATE bookings SET ref_number = ? WHERE id = ?
`);

for (const booking of oldBookings) {
    updateOldReference.run(
        generateRandomRefNumber(new Date().getFullYear()),
        booking.id
    );
}

db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS
    idx_bookings_ref_number ON bookings(ref_number);
`);

// E-ticket/payment fields
const ticketColumns = db.prepare(
    "PRAGMA table_info(bookings)"
).all().map(c => c.name);

if (!ticketColumns.includes("ticket_number")) {
    db.exec("ALTER TABLE bookings ADD COLUMN ticket_number TEXT");
}

if (!ticketColumns.includes("payment_collected_at")) {
    db.exec("ALTER TABLE bookings ADD COLUMN payment_collected_at TEXT");
}

if (!ticketColumns.includes("ticket_whatsapp_sent")) {
    db.exec(`
        ALTER TABLE bookings
        ADD COLUMN ticket_whatsapp_sent INTEGER NOT NULL DEFAULT 0
    `);
}

if (!ticketColumns.includes("ticket_token")) {
    db.exec("ALTER TABLE bookings ADD COLUMN ticket_token TEXT");
}

db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS
    idx_bookings_ticket_number
    ON bookings(ticket_number)
    WHERE ticket_number IS NOT NULL
`);

db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS
    idx_bookings_ticket_token
    ON bookings(ticket_token)
    WHERE ticket_token IS NOT NULL
`);

// Stable, unpredictable token used in each guest's private e-ticket link.
function generateUniqueTicketToken() {
    const checkStmt = db.prepare("SELECT 1 FROM bookings WHERE ticket_token = ?");
    for (let attempt = 0; attempt < 20; attempt++) {
        const token = crypto.randomBytes(16).toString("hex");
        if (!checkStmt.get(token)) return token;
    }
    return `${crypto.randomBytes(20).toString("hex")}${Date.now().toString(36)}`;
}

// Give existing tickets a link token the first time this version starts.
const tokenlessBookings = db.prepare(`
    SELECT id FROM bookings
    WHERE ticket_number IS NOT NULL
      AND (ticket_token IS NULL OR ticket_token = '')
`).all();

const updateTicketToken = db.prepare(
    "UPDATE bookings SET ticket_token = ? WHERE id = ?"
);

for (const booking of tokenlessBookings) {
    updateTicketToken.run(generateUniqueTicketToken(), booking.id);
}

// Middleware
app.use(express.json({ limit: "8mb" }));
app.use(express.urlencoded({ extended: true }));

app.use(session({
    name: "lsr_admin_session",
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: "strict",
        secure: false,
        maxAge: 2 * 60 * 60 * 1000
    }
}));

// Guest frontend
app.use(express.static(path.join(__dirname, "public")));
app.use("/image", express.static(path.join(__dirname, "images")));
app.use("/images", express.static(path.join(__dirname, "images")));
app.use("/js", express.static(path.join(__dirname, "public", "js")));

// Favicon
app.get("/favicon.ico", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "images", "logo.jpeg"));
});

// Authentication middleware
function requireAdmin(req, res, next) {
    if (req.session && req.session.isAdmin === true) {
        return next();
    }

    if (req.path.startsWith("/api/")) {
        return res.status(401).json({
            success: false,
            message: "Admin login required."
        });
    }

    return res.redirect("/admin/login");
}

// IMPORTANT: Login CSS must be accessible before authentication.
// Otherwise, the browser gets redirected to the login page instead of CSS.
app.get("/admin/admin.css", (req, res) => {
    res.sendFile(path.join(__dirname, "admin", "admin.css"));
});

// Admin login page
app.get("/admin/login", (req, res) => {
    if (req.session.isAdmin) {
        return res.redirect("/admin/dashboard");
    }

    res.sendFile(path.join(__dirname, "admin", "login.html"));
});

// Admin login API
app.post("/api/admin/login", async (req, res) => {
    try {
        const { username, password } = req.body;

        if (
            typeof username !== "string" ||
            typeof password !== "string"
        ) {
            return res.status(400).json({
                success: false,
                message: "Enter username and password."
            });
        }

        const validUsername =
            username === process.env.ADMIN_USERNAME;

        const validPassword = await bcrypt.compare(
            password,
            process.env.ADMIN_PASSWORD_HASH
        );

        if (!validUsername || !validPassword) {
            return res.status(401).json({
                success: false,
                message: "Invalid username or password."
            });
        }

        req.session.regenerate((error) => {
            if (error) {
                return res.status(500).json({
                    success: false,
                    message: "Unable to create admin session."
                });
            }

            req.session.isAdmin = true;
            req.session.username = username;

            req.session.save((saveError) => {
                if (saveError) {
                    return res.status(500).json({
                        success: false,
                        message: "Unable to save admin session."
                    });
                }

                res.json({
                    success: true,
                    message: "Login successful."
                });
            });
        });

    } catch (error) {
        console.error("Login error:", error);

        res.status(500).json({
            success: false,
            message: "Login failed."
        });
    }
});

// Protected admin dashboard
app.get("/admin/dashboard", requireAdmin, (req, res) => {
    res.sendFile(path.join(__dirname, "admin", "dashboard.html"));
});

// Admin JavaScript remains protected
app.get("/admin/admin.js", requireAdmin, (req, res) => {
    res.sendFile(path.join(__dirname, "admin", "admin.js"));
});

// Admin logout
app.post("/api/admin/logout", requireAdmin, (req, res) => {
    req.session.destroy((error) => {
        if (error) {
            return res.status(500).json({
                success: false,
                message: "Logout failed."
            });
        }

        res.clearCookie("lsr_admin_session");

        res.json({
            success: true,
            message: "Logged out successfully."
        });
    });
});

// Calculate stay duration
function calculateStayDays(checkin, checkout) {
    const start = Date.parse(checkin + "T00:00:00Z");
    const end = Date.parse(checkout + "T00:00:00Z");

    return Math.round((end - start) / 86400000);
}

// Normalize WhatsApp number
function normalizeWhatsAppNumber(value) {
    let digits = String(value || "").replace(/\D/g, "");

    if (digits.startsWith("00")) {
        digits = digits.slice(2);
    }

    if (digits.length === 10) {
        digits = `${process.env.WHATSAPP_COUNTRY_CODE || "91"}${digits}`;
    }

    if (digits.length < 11 || digits.length > 15) {
        throw new Error("Enter a valid WhatsApp number with country code.");
    }

    return digits;
}

// Base URL used inside shared e-ticket links. Set PUBLIC_BASE_URL in .env
// when the site runs behind a proxy or on a custom domain.
function getPublicBaseUrl(req) {
    const configured = String(process.env.PUBLIC_BASE_URL || "").trim();
    if (configured) return configured.replace(/\/+$/, "");
    return `${req.protocol}://${req.get("host")}`;
}

function buildTicketUrl(req, booking) {
    if (!booking || !booking.ticket_token) return "";
    return `${getPublicBaseUrl(req)}/t/${booking.ticket_token}`;
}

// Create the ticket number + private link token on demand. Used by the
// "send e-ticket" action so a guest always receives a working link.
function ensureBookingTicket(booking) {
    if (!booking) return null;

    if (booking.status === "Cancelled") {
        const error = new Error("Cannot generate an e-ticket for a cancelled booking.");
        error.statusCode = 400;
        throw error;
    }

    if (booking.ticket_number && booking.ticket_token) {
        return booking;
    }

    const ticketNumber = booking.ticket_number || generate5DigitTicketNumber(db);
    const ticketToken = booking.ticket_token || generateUniqueTicketToken();

    db.prepare(`
        UPDATE bookings
        SET ticket_number = COALESCE(ticket_number, ?),
            ticket_token = COALESCE(ticket_token, ?),
            status = CASE
                WHEN status = 'New' OR status = 'Payment Pending' THEN 'Payment Collected'
                ELSE status
            END,
            payment_collected_at = COALESCE(payment_collected_at, CURRENT_TIMESTAMP)
        WHERE id = ?
    `).run(ticketNumber, ticketToken, booking.id);

    const updated = db.prepare("SELECT * FROM bookings WHERE id = ?").get(booking.id);

    if (updated) {
        broadcastAdminEvent({
            type: "booking_updated",
            booking: updated
        });
    }

    return updated;
}

// Send booking confirmation WhatsApp message
async function sendGuestWhatsAppConfirmation({
    phoneNumber,
    fullName,
    referenceNumber,
    selectedPackage,
    checkin,
    checkout,
    totalAmount
}) {
    const {
        WHATSAPP_ACCESS_TOKEN,
        WHATSAPP_PHONE_NUMBER_ID,
        WHATSAPP_TEMPLATE_NAME,
        WHATSAPP_TEMPLATE_LANGUAGE = "en",
        WHATSAPP_API_VERSION = "v23.0"
    } = process.env;

    if (
        !WHATSAPP_ACCESS_TOKEN ||
        !WHATSAPP_PHONE_NUMBER_ID ||
        !WHATSAPP_TEMPLATE_NAME
    ) {
        return {
            configured: false,
            sent: false,
            message: "WhatsApp API is not configured yet."
        };
    }

    const packageNames = {
        stag: "Stag",
        couple: "Couple",
        couple_stay: "Couple with Stay"
    };

    const stayDates = selectedPackage === "couple_stay"
        ? `${checkin} to ${checkout}`
        : "Not applicable";

    const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: phoneNumber,
        type: "template",
        template: {
            name: WHATSAPP_TEMPLATE_NAME,
            language: {
                code: WHATSAPP_TEMPLATE_LANGUAGE
            },
            components: [{
                type: "body",
                parameters: [
                    { type: "text", text: fullName },
                    { type: "text", text: referenceNumber },
                    {
                        type: "text",
                        text: packageNames[selectedPackage] || selectedPackage
                    },
                    { type: "text", text: stayDates },
                    {
                        type: "text",
                        text: `₹${Number(totalAmount).toLocaleString("en-IN")}`
                    }
                ]
            }]
        }
    };

    const response = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
        }
    );

    const result = await response.json();

    if (!response.ok) {
        console.error("WhatsApp API error:", result);

        return {
            configured: true,
            sent: false,
            message: result.error?.message ||
                "WhatsApp message could not be sent."
        };
    }

    return {
        configured: true,
        sent: true,
        message: "WhatsApp confirmation submitted successfully."
    };
}

// Send e-ticket WhatsApp message
async function sendGuestETicket(booking) {
    const {
        WHATSAPP_ACCESS_TOKEN,
        WHATSAPP_PHONE_NUMBER_ID,
        WHATSAPP_TICKET_TEMPLATE_NAME,
        WHATSAPP_TEMPLATE_LANGUAGE = "en",
        WHATSAPP_API_VERSION = "v23.0"
    } = process.env;

    if (
        !WHATSAPP_ACCESS_TOKEN ||
        !WHATSAPP_PHONE_NUMBER_ID ||
        !WHATSAPP_TICKET_TEMPLATE_NAME
    ) {
        return {
            configured: false,
            sent: false,
            message: "Ticket WhatsApp template is not configured."
        };
    }

    const packageNames = {
        stag: "Stag",
        couple: "Couple",
        couple_stay: "Couple with Stay"
    };

    const stayDates = booking.checkin
        ? `${booking.checkin} to ${booking.checkout}`
        : "Not applicable";

    const recipient = normalizeWhatsAppNumber(booking.whatsapp);

    const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "template",
        template: {
            name: WHATSAPP_TICKET_TEMPLATE_NAME,
            language: {
                code: WHATSAPP_TEMPLATE_LANGUAGE
            },
            components: [{
                type: "body",
                parameters: [
                    { type: "text", text: booking.full_name },
                    { type: "text", text: booking.ticket_number },
                    {
                        type: "text",
                        text: packageNames[booking.package] || booking.package
                    },
                    { type: "text", text: stayDates },
                    {
                        type: "text",
                        text: `INR ${booking.total_amount}`
                    }
                ]
            }]
        }
    };

    const response = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
        }
    );

    const result = await response.json();

    if (!response.ok) {
        console.error("E-ticket WhatsApp API error:", result);

        return {
            configured: true,
            sent: false,
            message: "Ticket created, but WhatsApp delivery failed. You can retry."
        };
    }

    return {
        configured: true,
        sent: true,
        message: "E-ticket sent to guest on WhatsApp."
    };
}

// Public e-ticket share link (one stable, unguessable URL per guest)
app.get("/t/:token", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "ticket.html"));
});

app.get("/api/ticket/:token", (req, res) => {
    try {
        const token = String(req.params.token || "").trim().toLowerCase();

        if (!/^[a-f0-9]{16,64}$/.test(token)) {
            return res.status(400).json({
                success: false,
                message: "This e-ticket link is invalid."
            });
        }

        const booking = db.prepare(
            "SELECT * FROM bookings WHERE ticket_token = ?"
        ).get(token);

        if (!booking || !booking.ticket_number) {
            return res.status(404).json({
                success: false,
                message: "We could not find this e-ticket."
            });
        }

        res.set("Cache-Control", "no-store");

        res.json({
            success: true,
            ticket: {
                guestName: booking.full_name,
                ticketNumber: booking.ticket_number,
                passCode: String(booking.ticket_number).slice(-5),
                reference: booking.ref_number,
                packageCode: booking.package,
                packageName: getPackageLabel(booking.package),
                stayDays: booking.stay_days,
                checkin: booking.checkin,
                checkout: booking.checkout,
                totalAmount: booking.total_amount,
                status: booking.status,
                issuedAt: booking.payment_collected_at || booking.created_at,
                event: {
                    name: "New Year's Eve Gala Celebration 2027",
                    date: "31 Dec 2026",
                    time: "7:00 PM onwards",
                    venue: "Byrapura Village, Sagara Taluk, Shivamogga",
                    contacts: "+91 73777 34777 / +91 90368 54888",
                    website: "sahyadriresort.com"
                },
                ticketUrl: buildTicketUrl(req, booking)
            }
        });
    } catch (error) {
        console.error("Public ticket lookup error:", error);
        res.status(500).json({
            success: false,
            message: "Unable to load this e-ticket."
        });
    }
});

// Packages API
app.get("/api/packages", (req, res) => {
    try {
        const packages = db.prepare("SELECT * FROM packages ORDER BY sort_order ASC, id ASC").all();
        res.json({ success: true, packages });
    } catch (error) {
        console.error("Fetch packages error:", error);
        res.status(500).json({ success: false, message: "Unable to load packages." });
    }
});

app.get("/api/admin/packages", requireAdmin, (req, res) => {
    try {
        const packages = db.prepare("SELECT * FROM packages ORDER BY sort_order ASC, id ASC").all();
        res.json({ success: true, packages });
    } catch (error) {
        console.error("Admin fetch packages error:", error);
        res.status(500).json({ success: false, message: "Unable to load packages." });
    }
});

app.post("/api/admin/packages", requireAdmin, (req, res) => {
    try {
        const items = Array.isArray(req.body && req.body.packages) ? req.body.packages : null;

        if (!items || !items.length) {
            return res.status(400).json({
                success: false,
                message: "Provide at least one package to update."
            });
        }

        const normalized = [];
        for (const item of items) {
            const code = item && typeof item.code === "string" ? item.code.trim() : "";
            const name = item && typeof item.name === "string" ? item.name.trim() : "";
            const numPrice = Number(item && item.price);
            const description = item && typeof item.description === "string" ? item.description.trim() : null;

            if (!code || !name || !Number.isInteger(numPrice) || numPrice <= 0) {
                return res.status(400).json({
                    success: false,
                    message: "Each package needs a valid code, name, and positive price."
                });
            }

            normalized.push({ code, name, price: numPrice, description });
        }

        const existingCodes = new Set(db.prepare("SELECT code FROM packages").all().map(p => p.code));
        const missing = normalized.find(item => !existingCodes.has(item.code));
        if (missing) {
            return res.status(404).json({ success: false, message: `Package ${missing.code} not found.` });
        }

        const updatePackage = db.prepare(`
            UPDATE packages
            SET name = ?, price = ?, description = COALESCE(?, description)
            WHERE code = ?
        `);

        const applyUpdates = db.transaction((rows) => {
            rows.forEach(row => updatePackage.run(row.name, row.price, row.description, row.code));
        });
        applyUpdates(normalized);

        const updatedPackages = db.prepare("SELECT * FROM packages ORDER BY sort_order ASC, id ASC").all();

        broadcastAdminEvent({
            type: "packages_updated",
            packages: updatedPackages
        });

        res.json({
            success: true,
            message: `${normalized.length} package${normalized.length === 1 ? "" : "s"} updated.`,
            packages: updatedPackages
        });
    } catch (error) {
        console.error("Admin bulk update packages error:", error);
        res.status(500).json({ success: false, message: "Unable to update packages." });
    }
});

app.post("/api/admin/packages/:code", requireAdmin, (req, res) => {
    try {
        const { code } = req.params;
        const { name, price, description } = req.body;
        const numPrice = Number(price);

        if (!name || typeof name !== "string" || !name.trim() || !Number.isInteger(numPrice) || numPrice <= 0) {
            return res.status(400).json({
                success: false,
                message: "Valid package name and positive price are required."
            });
        }

        const result = db.prepare(`
            UPDATE packages
            SET name = ?, price = ?, description = COALESCE(?, description)
            WHERE code = ?
        `).run(name.trim(), numPrice, description !== undefined ? description.trim() : null, code);

        if (!result.changes) {
            return res.status(404).json({ success: false, message: "Package not found." });
        }

        const updatedPackage = db.prepare("SELECT * FROM packages WHERE code = ?").get(code);

        broadcastAdminEvent({
            type: "package_updated",
            package: updatedPackage
        });

        res.json({
            success: true,
            message: `Package ${updatedPackage.name} updated to ₹${numPrice.toLocaleString("en-IN")}.`,
            package: updatedPackage
        });
    } catch (error) {
        console.error("Admin update package error:", error);
        res.status(500).json({ success: false, message: "Unable to update package." });
    }
});

// Create guest booking enquiry
app.post("/api/bookings", async (req, res) => {
    try {
        const {
            fullName,
            whatsapp,
            email,
            age,
            dob,
            anniversary,
            package: selectedPackage,
            checkin,
            checkout
        } = req.body;

        if (
            typeof fullName !== "string" ||
            typeof whatsapp !== "string" ||
            typeof email !== "string" ||
            typeof dob !== "string" ||
            !fullName.trim() ||
            !whatsapp.trim() ||
            !email.trim() ||
            !dob ||
            !age ||
            !selectedPackage
        ) {
            return res.status(400).json({
                success: false,
                message: "Please complete all mandatory fields."
            });
        }

        const cleanEmail = email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
            return res.status(400).json({
                success: false,
                message: "Please enter a valid email address."
            });
        }

        // WhatsApp number validation: digits only, exactly 10 digits
        const cleanWhatsApp = String(whatsapp || "").trim();
        if (!/^\d{10}$/.test(cleanWhatsApp)) {
            return res.status(400).json({
                success: false,
                message: "WhatsApp number must be exactly 10 digits (digits 0-9 only)."
            });
        }

        const normalizedWhatsApp = `91${cleanWhatsApp}`;

        const numericAge = Number(age);
        if (
            !Number.isInteger(numericAge) ||
            numericAge < 18 ||
            numericAge > 120
        ) {
            return res.status(400).json({
                success: false,
                message: "Guest must be at least 18 years old."
            });
        }

        // Look up package from database
        const pkg = db.prepare("SELECT * FROM packages WHERE code = ?").get(selectedPackage);
        if (!pkg) {
            return res.status(400).json({
                success: false,
                message: "Invalid package selected."
            });
        }

        let stayDays = 0;
        let totalAmount = pkg.price;

        if (pkg.has_stay) {
            if (!checkin || !checkout) {
                return res.status(400).json({
                    success: false,
                    message: "Stay dates are required for this package."
                });
            }

            stayDays = calculateStayDays(checkin, checkout);

            if (!Number.isInteger(stayDays) || stayDays < 1) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid check-in and check-out stay dates."
                });
            }

            totalAmount = pkg.price * stayDays;
        }

        // Prevent duplicate rapid submissions (within 20 seconds)
        const recentBooking = db.prepare(`
            SELECT id, ref_number FROM bookings
            WHERE whatsapp = ? AND full_name = ? AND created_at >= datetime('now', '-20 seconds')
        `).get(cleanWhatsApp, fullName.trim());

        if (recentBooking) {
            return res.status(409).json({
                success: false,
                message: "A registration with these details was just submitted. Please check your confirmation."
            });
        }

        const year = new Date().getFullYear();
        const referenceNumber = generateRandomRefNumber(year);

        const insert = db.prepare(`
            INSERT INTO bookings (
                full_name, whatsapp, email, age, dob, anniversary,
                package, checkin, checkout, stay_days,
                total_amount, status, ref_number
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New', ?)
        `);

        const result = insert.run(
            fullName.trim(),
            cleanWhatsApp,
            cleanEmail,
            numericAge,
            dob,
            anniversary || null,
            selectedPackage,
            pkg.has_stay ? checkin : null,
            pkg.has_stay ? checkout : null,
            stayDays,
            totalAmount,
            referenceNumber
        );

        const bookingId = Number(result.lastInsertRowid);

        // Immediately push new enquiry details to all open admin panels
        try {
            const savedBooking = db.prepare(
                "SELECT * FROM bookings WHERE id = ?"
            ).get(bookingId);

            if (savedBooking) {
                broadcastAdminEvent({
                    type: "new_booking",
                    booking: savedBooking
                });
            }
        } catch (pushError) {
            console.error("Real-time admin notification error:", pushError);
        }

        const bookingRecord = {
            id: bookingId,
            ref_number: referenceNumber,
            full_name: fullName.trim(),
            whatsapp: cleanWhatsApp,
            email: cleanEmail,
            age: numericAge,
            dob,
            anniversary: anniversary || null,
            package: selectedPackage,
            package_name: pkg.name,
            package_price: pkg.price,
            checkin: pkg.has_stay ? checkin : null,
            checkout: pkg.has_stay ? checkout : null,
            stay_days: stayDays,
            total_amount: totalAmount,
            status: "PAYMENT PENDING",
            created_at: new Date().toISOString()
        };

        let whatsappResult;

        try {
            whatsappResult = await sendGuestWhatsAppConfirmation({
                phoneNumber: normalizedWhatsApp,
                fullName: fullName.trim(),
                referenceNumber,
                selectedPackage,
                checkin: pkg.has_stay ? checkin : null,
                checkout: pkg.has_stay ? checkout : null,
                totalAmount
            });
        } catch (whatsappError) {
            console.error("WhatsApp send error:", whatsappError);

            whatsappResult = {
                configured: true,
                sent: false,
                message: "Booking saved, but WhatsApp delivery could not be completed."
            };
        }

        res.status(201).json({
            success: true,
            message: "Registration submitted successfully.",
            referenceNumber,
            totalAmount,
            booking: bookingRecord,
            whatsappSent: whatsappResult.sent,
            whatsappConfigured: whatsappResult.configured,
            whatsappMessage: whatsappResult.message
        });

    } catch (error) {
        console.error("Booking error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to save registration."
        });
    }
});

// Real-time admin push notifications (Server-Sent Events)
const adminClients = new Set();

function broadcastAdminEvent(data) {
    if (adminClients.size === 0) return;
    const payload = `data: ${JSON.stringify(data)}\n\n`;
    for (const client of adminClients) {
        try {
            client.write(payload);
        } catch (err) {
            adminClients.delete(client);
        }
    }
}

// Admin real-time event stream
app.get("/api/admin/events", requireAdmin, (req, res) => {
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive"
    });

    if (typeof res.flushHeaders === "function") {
        res.flushHeaders();
    }

    res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);
    adminClients.add(res);

    // Keepalive ping every 20 seconds to prevent timeouts
    const heartbeat = setInterval(() => {
        try {
            res.write(": keepalive\n\n");
        } catch (err) {
            clearInterval(heartbeat);
            adminClients.delete(res);
        }
    }, 20000);

    const cleanup = () => {
        clearInterval(heartbeat);
        adminClients.delete(res);
    };

    req.on("close", cleanup);
    res.on("close", cleanup);
});

// Admin booking list
app.get("/api/admin/bookings", requireAdmin, (req, res) => {
    const bookings = db.prepare(`
        SELECT * FROM bookings ORDER BY id DESC
    `).all().map(booking => ({
        ...booking,
        ticket_url: buildTicketUrl(req, booking)
    }));

    res.json({
        success: true,
        bookings
    });
});

// Update booking status
app.patch("/api/admin/bookings/:id/status", requireAdmin, (req, res) => {
    const allowedStatuses = [
        "New",
        "Payment Pending",
        "Contacted",
        "Confirmed",
        "Payment Collected",
        "Cancelled"
    ];

    const { status } = req.body;
    const id = Number(req.params.id);

    if (
        !Number.isInteger(id) ||
        !allowedStatuses.includes(status)
    ) {
        return res.status(400).json({
            success: false,
            message: "Invalid booking or status."
        });
    }

    const result = db.prepare(`
        UPDATE bookings SET status = ? WHERE id = ?
    `).run(status, id);

    if (!result.changes) {
        return res.status(404).json({
            success: false,
            message: "Booking not found."
        });
    }

    const updatedBooking = db.prepare(
        "SELECT * FROM bookings WHERE id = ?"
    ).get(id);

    if (updatedBooking) {
        broadcastAdminEvent({
            type: "booking_updated",
            booking: updatedBooking
        });
    }

    res.json({
        success: true,
        message: `Status updated to ${status}.`,
        booking: updatedBooking
    });
});

function generate5DigitTicketNumber(dbInstance, year = new Date().getFullYear()) {
    let ticketNum = "";
    let exists = true;
    let attempts = 0;
    while (exists && attempts < 100) {
        attempts++;
        const random5 = Math.floor(10000 + Math.random() * 90000);
        ticketNum = `LSR-TKT-${year}-${random5}`;
        const check = dbInstance.prepare("SELECT id FROM bookings WHERE ticket_number = ?").get(ticketNum);
        if (!check) exists = false;
    }
    return ticketNum;
}

const DEFAULT_PACKAGE_NAMES = {
    stag: "Stag Entry",
    couple: "Couple Entry",
    couple_stay: "Couple with Stay"
};

function getPackageLabel(code) {
    try {
        const row = db.prepare("SELECT name FROM packages WHERE code = ?").get(code);
        if (row && row.name) return row.name;
    } catch (error) {
        // Fall through to the defaults below.
    }
    return DEFAULT_PACKAGE_NAMES[code] || code || "-";
}

function getStayLabel(booking) {
    if (!booking.checkin || !booking.checkout) return "Not applicable";
    const nights = Number(booking.stay_days) > 0 ? Number(booking.stay_days) : 1;
    return `${booking.checkin} to ${booking.checkout} (${nights} night${nights === 1 ? "" : "s"})`;
}

function getPdfAttachment(req) {
    const encoded = String(req.body && req.body.pdfBase64 || "");
    if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        const error = new Error("A valid PDF attachment is required.");
        error.statusCode = 400;
        throw error;
    }

    const pdf = Buffer.from(encoded, "base64");
    if (pdf.length > 5 * 1024 * 1024) {
        const error = new Error("PDF attachments must be 5 MB or smaller.");
        error.statusCode = 413;
        throw error;
    }
    if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
        const error = new Error("The attachment is not a valid PDF.");
        error.statusCode = 400;
        throw error;
    }
    return pdf;
}

function getDocumentFileName(type, booking) {
    const reference = String(booking.ref_number || "LSR").replace(/[^A-Za-z0-9_-]/g, "");
    return type === "ticket"
        ? `E_Ticket_${String(booking.ticket_number || reference).replace(/[^A-Za-z0-9_-]/g, "")}.pdf`
        : `Registration_Confirmation_${reference}.pdf`;
}

function getGuestMessage(booking, type, ticketUrl) {
    const isTicket = type === "ticket";
    const paymentStatus = isTicket
        ? "Completed"
        : booking.status === "Cancelled"
            ? "Cancelled"
            : /COMPLETED|COLLECTED|CONFIRMED|APPROVED/i.test(String(booking.status || ""))
                ? "Completed"
                : "Pending";
    const lines = [
        `Hello ${booking.full_name},`,
        "",
        isTicket
            ? "Your Lords Sahyadri Resort entry e-ticket is ready. The PDF is attached."
            : "Your Lords Sahyadri Resort registration is confirmed. Your confirmation PDF is attached.",
        "",
        `Guest: ${booking.full_name || "-"}`,
        `Booking reference: ${booking.ref_number || "-"}`,
        ...(isTicket ? [`Ticket number: ${booking.ticket_number || "-"}`, `Pass code: ${String(booking.ticket_number || "").slice(-5) || "-"}`] : []),
        `WhatsApp: +91 ${booking.whatsapp || "-"}`,
        `Email: ${booking.email || "-"}`,
        `Date of birth / age: ${booking.dob || "-"} / ${booking.age || "-"} years`,
        `Anniversary: ${booking.anniversary || "Not provided"}`,
        `Package: ${getPackageLabel(booking.package)}`,
        `Stay: ${getStayLabel(booking)}`,
        `Total amount: INR ${Number(booking.total_amount || 0).toLocaleString("en-IN")}`,
        `Payment status: ${paymentStatus}`,
        ...(isTicket ? [`View e-ticket: ${ticketUrl}`] : ["Entry requires the official e-ticket issued after payment verification."]),
        "",
        "Event: 31 December 2026, 7:00 PM onwards",
        "Venue: Byrapura Village, Sagara Taluk, Shivamogga, Karnataka",
        "Contact: +91 73777 34777 / +91 90368 54888",
        "Website: sahyadriresort.com",
        "",
        "Warm regards,",
        "Lords Sahyadri Resort"
    ];
    return lines.join("\n");
}

async function sendWhatsAppDocument(booking, type, pdf, filename) {
    const {
        WHATSAPP_ACCESS_TOKEN,
        WHATSAPP_PHONE_NUMBER_ID,
        WHATSAPP_DOCUMENT_TEMPLATE_NAME,
        WHATSAPP_TICKET_DOCUMENT_TEMPLATE_NAME,
        WHATSAPP_TEMPLATE_LANGUAGE = "en",
        WHATSAPP_API_VERSION = "v23.0"
    } = process.env;
    const templateName = type === "ticket"
        ? WHATSAPP_TICKET_DOCUMENT_TEMPLATE_NAME
        : WHATSAPP_DOCUMENT_TEMPLATE_NAME;

    if (!WHATSAPP_ACCESS_TOKEN || !WHATSAPP_PHONE_NUMBER_ID || !templateName) {
        const error = new Error("WhatsApp document delivery is not configured. Configure the API credentials and approved document-header template.");
        error.statusCode = 503;
        throw error;
    }

    const recipient = normalizeWhatsAppNumber(booking.whatsapp);
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", new Blob([pdf], { type: "application/pdf" }), filename);
    const uploadResponse = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/media`,
        {
            method: "POST",
            headers: { Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}` },
            body: form
        }
    );
    const uploadResult = await uploadResponse.json();
    if (!uploadResponse.ok || !uploadResult.id) {
        console.error("WhatsApp PDF upload error:", uploadResult);
        const error = new Error(uploadResult.error && uploadResult.error.message || "WhatsApp could not accept the PDF attachment.");
        error.statusCode = 502;
        throw error;
    }

    const packageNames = {
        stag: "Stag Entry",
        couple: "Couple Entry",
        couple_stay: "Couple with Stay"
    };
    const stay = getStayLabel(booking);
    const bodyParameters = type === "ticket"
        ? [
            booking.full_name || "-",
            booking.ticket_number || "-",
            packageNames[booking.package] || booking.package || "-",
            stay,
            `INR ${Number(booking.total_amount || 0).toLocaleString("en-IN")}`
        ]
        : [
            booking.full_name || "-",
            booking.ref_number || "-",
            packageNames[booking.package] || booking.package || "-",
            stay,
            `INR ${Number(booking.total_amount || 0).toLocaleString("en-IN")}`
        ];
    const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "template",
        template: {
            name: templateName,
            language: { code: WHATSAPP_TEMPLATE_LANGUAGE },
            components: [
                {
                    type: "header",
                    parameters: [{
                        type: "document",
                        document: { id: uploadResult.id, filename }
                    }]
                },
                {
                    type: "body",
                    parameters: bodyParameters.map(text => ({ type: "text", text: String(text) }))
                }
            ]
        }
    };
    const messageResponse = await fetch(
        `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
        }
    );
    const messageResult = await messageResponse.json();
    if (!messageResponse.ok) {
        console.error("WhatsApp document message error:", messageResult);
        const error = new Error(messageResult.error && messageResult.error.message || "WhatsApp could not send the document and confirmation details.");
        error.statusCode = 502;
        throw error;
    }
}

function createEmailTransporter() {
    const { SMTP_HOST, SMTP_PORT = "587", SMTP_SECURE, SMTP_USER, SMTP_PASS, EMAIL_FROM } = process.env;
    const port = Number(SMTP_PORT);
    if (!SMTP_HOST || !EMAIL_FROM || !Number.isInteger(port) || port < 1 || port > 65535) {
        const error = new Error("Email delivery is not configured. Set SMTP_HOST, SMTP_PORT, and EMAIL_FROM.");
        error.statusCode = 503;
        throw error;
    }
    if (Boolean(SMTP_USER) !== Boolean(SMTP_PASS)) {
        const error = new Error("Configure both SMTP_USER and SMTP_PASS, or leave both blank for an unauthenticated SMTP relay.");
        error.statusCode = 503;
        throw error;
    }
    return nodemailer.createTransport({
        host: SMTP_HOST,
        port,
        secure: SMTP_SECURE === "true" || port === 465,
        ...(SMTP_USER ? { auth: { user: SMTP_USER, pass: SMTP_PASS } } : {})
    });
}

// Generate E-Ticket for a booking
app.post("/api/admin/bookings/:id/generate-ticket", requireAdmin, (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ success: false, message: "Invalid booking ID." });
        }

        const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found." });
        }

        if (booking.status === "Cancelled") {
            return res.status(400).json({ success: false, message: "Cannot generate e-ticket for cancelled bookings." });
        }

        const ticketNumber = booking.ticket_number || generate5DigitTicketNumber(db);
        const ticketToken = booking.ticket_token || generateUniqueTicketToken();

        db.prepare(`
            UPDATE bookings
            SET ticket_number = COALESCE(ticket_number, ?),
                ticket_token = COALESCE(ticket_token, ?),
                status = CASE WHEN status = 'New' OR status = 'Payment Pending' THEN 'Payment Collected' ELSE status END,
                payment_collected_at = COALESCE(payment_collected_at, CURRENT_TIMESTAMP)
            WHERE id = ?
        `).run(ticketNumber, ticketToken, id);

        const updatedBooking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);
        const ticketUrl = buildTicketUrl(req, updatedBooking);

        broadcastAdminEvent({
            type: "booking_updated",
            booking: updatedBooking
        });

        res.json({
            success: true,
            ticketNumber,
            ticketUrl,
            message: `E-Ticket ${ticketNumber} generated successfully.`,
            booking: updatedBooking
        });
    } catch (error) {
        console.error("Generate ticket error:", error);
        res.status(500).json({ success: false, message: "Unable to generate e-ticket." });
    }
});

// Send a booking document and its details through WhatsApp.
app.post("/api/admin/bookings/:id/send-whatsapp", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ success: false, message: "Invalid booking ID." });
        }
        let booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found." });
        }

        const requestedType = String((req.body && req.body.type) || "").toLowerCase();
        if (requestedType !== "ticket" && requestedType !== "registration") {
            return res.status(400).json({ success: false, message: "Choose a registration confirmation or e-ticket." });
        }
        const type = requestedType;

        if (type === "ticket") {
            booking = ensureBookingTicket(booking);
        }

        const pdf = getPdfAttachment(req);
        const filename = getDocumentFileName(type, booking);
        await sendWhatsAppDocument(booking, type, pdf, filename);
        if (type === "ticket") {
            db.prepare("UPDATE bookings SET ticket_whatsapp_sent = 1 WHERE id = ?").run(id);
            booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);
        }

        const ticketUrl = buildTicketUrl(req, booking);
        res.json({
            success: true,
            type,
            ticketNumber: booking.ticket_number || null,
            ticketUrl,
            whatsappSent: true,
            message: type === "ticket"
                ? "E-ticket PDF and details sent on WhatsApp."
                : "Registration confirmation PDF and details sent on WhatsApp.",
            booking
        });
    } catch (error) {
        console.error("Send WhatsApp error:", error);
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || "Unable to send WhatsApp document."
        });
    }
});

// Send a booking document and its details through email.
app.post("/api/admin/bookings/:id/send-email", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id < 1) {
            return res.status(400).json({ success: false, message: "Invalid booking ID." });
        }
        let booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);
        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found." });
        }

        if (!booking.email || !booking.email.includes("@")) {
            return res.status(400).json({ success: false, message: "Guest email is missing or invalid." });
        }

        const requestedType = String((req.body && req.body.type) || "").toLowerCase();
        if (requestedType !== "ticket" && requestedType !== "registration") {
            return res.status(400).json({ success: false, message: "Choose a registration confirmation or e-ticket." });
        }
        const type = requestedType;

        if (type === "ticket") {
            booking = ensureBookingTicket(booking);
        }

        const pdf = getPdfAttachment(req);
        const filename = getDocumentFileName(type, booking);
        const ticketUrl = buildTicketUrl(req, booking);
        const transporter = createEmailTransporter();
        const subject = type === "ticket"
            ? `Your E-Ticket ${booking.ticket_number} - Lords Sahyadri Resort`
            : `Registration Confirmation ${booking.ref_number || ""} - Lords Sahyadri Resort`;
        await transporter.sendMail({
            from: process.env.EMAIL_FROM,
            to: booking.email,
            subject,
            text: getGuestMessage(booking, type, ticketUrl),
            attachments: [{
                filename,
                content: pdf,
                contentType: "application/pdf"
            }]
        });

        res.json({
            success: true,
            type,
            ticketNumber: booking.ticket_number || null,
            ticketUrl,
            emailSent: true,
            message: `PDF and booking details emailed to ${booking.email}.`,
            booking
        });
    } catch (error) {
        console.error("Send Email error:", error);
        res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || "Unable to send email document."
        });
    }
});

// Collect payment, generate ticket and send it to the guest
app.post(
    "/api/admin/bookings/:id/collect-payment",
    requireAdmin,
    async (req, res) => {
        try {
            const id = Number(req.params.id);

            if (!Number.isInteger(id) || id < 1) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid booking."
                });
            }

            const booking = db.prepare(
                "SELECT * FROM bookings WHERE id = ?"
            ).get(id);

            if (!booking) {
                return res.status(404).json({
                    success: false,
                    message: "Booking not found."
                });
            }

            if (booking.status === "Cancelled") {
                return res.status(400).json({
                    success: false,
                    message: "Cancelled bookings cannot be marked as paid."
                });
            }

            if (booking.ticket_whatsapp_sent) {
                return res.json({
                    success: true,
                    ticketNumber: booking.ticket_number,
                    ticketUrl: buildTicketUrl(req, booking),
                    whatsappSent: true,
                    message: "Payment is already recorded and the ticket was already sent."
                });
            }

            const ticketNumber = booking.ticket_number || generate5DigitTicketNumber(db);
            const ticketToken = booking.ticket_token || generateUniqueTicketToken();

            db.prepare(`
                UPDATE bookings
                SET status = 'Payment Collected',
                    ticket_number = COALESCE(ticket_number, ?),
                    ticket_token = COALESCE(ticket_token, ?),
                    payment_collected_at = COALESCE(
                        payment_collected_at,
                        CURRENT_TIMESTAMP
                    )
                WHERE id = ?
            `).run(ticketNumber, ticketToken, id);

            let updatedBooking = db.prepare(
                "SELECT * FROM bookings WHERE id = ?"
            ).get(id);

            if (updatedBooking) {
                broadcastAdminEvent({
                    type: "booking_updated",
                    booking: updatedBooking
                });
            }

            let delivery;

            try {
                delivery = await sendGuestETicket(updatedBooking);
            } catch (error) {
                console.error("E-ticket WhatsApp send error:", error);

                delivery = {
                    configured: true,
                    sent: false,
                    message: "Ticket created, but WhatsApp delivery failed. You can retry."
                };
            }

            if (delivery.sent) {
                db.prepare(`
                    UPDATE bookings
                    SET ticket_whatsapp_sent = 1
                    WHERE id = ?
                `).run(id);

                const finalBooking = db.prepare(
                    "SELECT * FROM bookings WHERE id = ?"
                ).get(id);

                if (finalBooking) {
                    broadcastAdminEvent({
                        type: "booking_updated",
                        booking: finalBooking
                    });
                }
            }

            res.json({
                success: true,
                ticketNumber,
                ticketUrl: buildTicketUrl(req, updatedBooking),
                whatsappSent: delivery.sent,
                whatsappConfigured: delivery.configured,
                message: delivery.message
            });

        } catch (error) {
            console.error("Payment collection error:", error);

            res.status(500).json({
                success: false,
                message: "Unable to process payment collection."
            });
        }
    }
);

// Excel export - admin only
app.get(
    "/api/admin/bookings/export.xlsx",
    requireAdmin,
    async (req, res) => {
        try {
            const rawBookings = db.prepare(`
                SELECT * FROM bookings ORDER BY id DESC
            `).all();

            const packagesMap = {};
            const dbPackages = db.prepare("SELECT code, name FROM packages").all();
            dbPackages.forEach(p => packagesMap[p.code] = p.name);

            const exportData = rawBookings.map(b => ({
                ref_number: b.ref_number || "-",
                full_name: b.full_name || "-",
                whatsapp: b.whatsapp ? `+91 ${b.whatsapp}` : "-",
                email: b.email || "-",
                package_name: packagesMap[b.package] || b.package || "-",
                stay_days: b.stay_days > 0 ? `${b.stay_days} Day(s)` : "N/A",
                checkin: b.checkin || "-",
                checkout: b.checkout || "-",
                total_amount: b.total_amount || 0,
                status: b.status || "New",
                ticket_number: b.ticket_number || "Not Generated"
            }));

            const workbook = new ExcelJS.Workbook();
            const sheet = workbook.addWorksheet("Booking Registrations");

            sheet.columns = [
                { header: "Booking Reference Number", key: "ref_number", width: 26 },
                { header: "Guest Name", key: "full_name", width: 25 },
                { header: "WhatsApp Number", key: "whatsapp", width: 20 },
                { header: "Email", key: "email", width: 28 },
                { header: "Package Name", key: "package_name", width: 22 },
                { header: "Stay Days", key: "stay_days", width: 14 },
                { header: "Check-in Date", key: "checkin", width: 16 },
                { header: "Check-out Date", key: "checkout", width: 16 },
                { header: "Amount (INR)", key: "total_amount", width: 18 },
                { header: "Payment Status", key: "status", width: 20 },
                { header: "Ticket Number", key: "ticket_number", width: 26 }
            ];

            sheet.addRows(exportData);

            sheet.getRow(1).font = { bold: true };
            sheet.views = [{ state: "frozen", ySplit: 1 }];

            sheet.autoFilter = {
                from: "A1",
                to: "K1"
            };

            res.setHeader(
                "Content-Type",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            );

            res.setHeader(
                "Content-Disposition",
                'attachment; filename="Lords_Sahyadri_Booking_Registrations.xlsx"'
            );

            await workbook.xlsx.write(res);
            res.end();

        } catch (error) {
            console.error("Excel export error:", error);

            if (!res.headersSent) {
                res.status(500).json({
                    success: false,
                    message: "Unable to generate Excel file."
                });
            }
        }
    }
);

// Health check
app.get("/api/health", (req, res) => {
    res.json({
        application: "Resort Booking System",
        status: "online"
    });
});

// Start server ONCE, after all routes are registered
app.listen(PORT, "0.0.0.0", () => {
    console.log("----------------------------------");
    console.log("Resort Booking System is running");
    console.log(`Guest form: http://localhost:${PORT}`);
    console.log(`Admin login: http://localhost:${PORT}/admin/login`);
    console.log("----------------------------------");
});
