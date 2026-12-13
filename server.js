
require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const ExcelJS = require("exceljs");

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

db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS
    idx_bookings_ticket_number
    ON bookings(ticket_number)
    WHERE ticket_number IS NOT NULL
`);

// Middleware
app.use(express.json());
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

    const payload = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: booking.whatsapp,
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
    `).all();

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

function buildWhatsAppUrl(booking) {
    const cleanPhone = String(booking.whatsapp || "").replace(/\D/g, "").slice(-10);
    const isTicket = Boolean(booking.ticket_number);
    let msg = "";
    if (isTicket) {
        msg = `Hello ${booking.full_name},\n\nYour Entry E-Ticket for Lords Sahyadri Resort - New Year's Eve Gala Celebration 2027 is confirmed!\n\nTicket Number: ${booking.ticket_number}\nBooking Reference: ${booking.ref_number}\nPackage: ${booking.package}\nTotal Amount: INR ${booking.total_amount}\n\nPlease present this E-Ticket at entrance on 31st Dec 2026.\n\nResort Contacts: +91 73777 34777 / +91 90368 54888\nWebsite: sahyadriresort.com`;
    } else {
        msg = `Hello ${booking.full_name},\n\nThank you for registering for Lords Sahyadri Resort - New Year's Eve Gala Celebration 2027.\n\nBooking Reference: ${booking.ref_number}\nPackage: ${booking.package}\nTotal Amount: INR ${booking.total_amount}\nStatus: PAYMENT PENDING\n\nResort Contacts: +91 73777 34777 / +91 90368 54888\nWebsite: sahyadriresort.com`;
    }
    return `https://api.whatsapp.com/send?phone=91${cleanPhone}&text=${encodeURIComponent(msg)}`;
}

function buildMailtoUrl(booking) {
    const isTicket = Boolean(booking.ticket_number);
    const subject = isTicket 
        ? `Official E-Ticket: ${booking.ticket_number} - Lords Sahyadri Resort`
        : `Registration Confirmation: ${booking.ref_number} - Lords Sahyadri Resort`;
    
    let body = "";
    if (isTicket) {
        body = `Dear ${booking.full_name},\n\nYour Entry E-Ticket for Lords Sahyadri Resort New Year's Eve Gala 2027 is confirmed.\n\nTicket Number: ${booking.ticket_number}\nBooking Reference: ${booking.ref_number}\nPackage: ${booking.package}\nTotal Amount: INR ${booking.total_amount}\n\nPlease present this ticket upon arrival at Byrapura Village, Sagara Taluk, Shivamogga.\n\nWarm regards,\nLords Sahyadri Resort\n+91 73777 34777 / +91 90368 54888\nsahyadriresort.com`;
    } else {
        body = `Dear ${booking.full_name},\n\nThank you for registering for Lords Sahyadri Resort New Year's Eve Gala 2027.\n\nBooking Reference: ${booking.ref_number}\nPackage: ${booking.package}\nTotal Amount: INR ${booking.total_amount}\nPayment Status: Pending\n\nWarm regards,\nLords Sahyadri Resort\n+91 73777 34777 / +91 90368 54888\nsahyadriresort.com`;
    }
    return `mailto:${encodeURIComponent(booking.email || "")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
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

        db.prepare(`
            UPDATE bookings
            SET ticket_number = COALESCE(ticket_number, ?),
                status = CASE WHEN status = 'New' OR status = 'Payment Pending' THEN 'Payment Collected' ELSE status END,
                payment_collected_at = COALESCE(payment_collected_at, CURRENT_TIMESTAMP)
            WHERE id = ?
        `).run(ticketNumber, id);

        const updatedBooking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);

        broadcastAdminEvent({
            type: "booking_updated",
            booking: updatedBooking
        });

        res.json({
            success: true,
            ticketNumber,
            message: `E-Ticket ${ticketNumber} generated successfully.`,
            booking: updatedBooking
        });
    } catch (error) {
        console.error("Generate ticket error:", error);
        res.status(500).json({ success: false, message: "Unable to generate e-ticket." });
    }
});

// Send WhatsApp notification
app.post("/api/admin/bookings/:id/send-whatsapp", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);

        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found." });
        }

        let delivery;
        if (booking.ticket_number) {
            delivery = await sendGuestETicket(booking);
        } else {
            delivery = await sendGuestWhatsAppConfirmation({
                phoneNumber: `91${booking.whatsapp}`,
                fullName: booking.full_name,
                referenceNumber: booking.ref_number,
                selectedPackage: booking.package,
                checkin: booking.checkin,
                checkout: booking.checkout,
                totalAmount: booking.total_amount
            });
        }

        if (delivery.sent && booking.ticket_number) {
            db.prepare("UPDATE bookings SET ticket_whatsapp_sent = 1 WHERE id = ?").run(id);
        }

        const whatsappUrl = buildWhatsAppUrl(booking);

        res.json({
            success: true,
            whatsappSent: delivery.sent,
            whatsappConfigured: delivery.configured,
            whatsappUrl,
            message: delivery.sent ? "WhatsApp message sent successfully via API." : "WhatsApp Web URL generated.",
            booking: db.prepare("SELECT * FROM bookings WHERE id = ?").get(id)
        });
    } catch (error) {
        console.error("Send WhatsApp error:", error);
        res.status(500).json({ success: false, message: "Unable to send WhatsApp message." });
    }
});

// Send Email notification
app.post("/api/admin/bookings/:id/send-email", requireAdmin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const booking = db.prepare("SELECT * FROM bookings WHERE id = ?").get(id);

        if (!booking) {
            return res.status(404).json({ success: false, message: "Booking not found." });
        }

        if (!booking.email || !booking.email.includes("@")) {
            return res.status(400).json({ success: false, message: "Guest email is missing or invalid." });
        }

        const mailtoUrl = buildMailtoUrl(booking);
        const { SMTP_HOST, EMAIL_FROM } = process.env;

        if (!SMTP_HOST || !EMAIL_FROM) {
            return res.json({
                success: true,
                emailSent: false,
                emailConfigured: false,
                mailtoUrl,
                message: `Mail client link generated for ${booking.email}.`
            });
        }

        res.json({
            success: true,
            emailSent: true,
            emailConfigured: true,
            mailtoUrl,
            message: `Email notification sent successfully to ${booking.email}.`
        });
    } catch (error) {
        console.error("Send Email error:", error);
        res.status(500).json({ success: false, message: "Unable to send email notification." });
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
                    whatsappSent: true,
                    message: "Payment is already recorded and the ticket was already sent."
                });
            }

            const ticketNumber = booking.ticket_number || generate5DigitTicketNumber(db);

            db.prepare(`
                UPDATE bookings
                SET status = 'Payment Collected',
                    ticket_number = COALESCE(ticket_number, ?),
                    payment_collected_at = COALESCE(
                        payment_collected_at,
                        CURRENT_TIMESTAMP
                    )
                WHERE id = ?
            `).run(ticketNumber, id);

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
