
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
        `LSR-${new Date().getFullYear()}-${String(booking.id).padStart(5, "0")}`,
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

// Create guest booking enquiry
app.post("/api/bookings", async (req, res) => {
    try {
        const {
            fullName,
            whatsapp,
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
            typeof dob !== "string" ||
            !fullName.trim() ||
            !whatsapp.trim() ||
            !dob ||
            !age ||
            !selectedPackage
        ) {
            return res.status(400).json({
                success: false,
                message: "Please complete all mandatory fields."
            });
        }

        let normalizedWhatsApp;

        try {
            normalizedWhatsApp = normalizeWhatsAppNumber(whatsapp);
        } catch (phoneError) {
            return res.status(400).json({
                success: false,
                message: phoneError.message
            });
        }

        const numericAge = Number(age);

        if (
            !Number.isInteger(numericAge) ||
            numericAge < 18 ||
            numericAge > 120
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid age."
            });
        }

        const validPackages = {
            stag: 2999,
            couple: 5499,
            couple_stay: 10999
        };

        if (!Object.hasOwn(validPackages, selectedPackage)) {
            return res.status(400).json({
                success: false,
                message: "Invalid package."
            });
        }

        let stayDays = 0;
        let totalAmount = validPackages[selectedPackage];

        if (selectedPackage === "couple_stay") {
            if (!checkin || !checkout) {
                return res.status(400).json({
                    success: false,
                    message: "Stay dates are required."
                });
            }

            stayDays = calculateStayDays(checkin, checkout);

            if (!Number.isInteger(stayDays) || stayDays < 1) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid stay dates."
                });
            }

            totalAmount = 10999 * stayDays;
        }

        const year = new Date().getFullYear();

        const insert = db.prepare(`
            INSERT INTO bookings (
                full_name, whatsapp, age, dob, anniversary,
                package, checkin, checkout, stay_days,
                total_amount, status
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'New')
        `);

        const result = insert.run(
            fullName.trim(),
            normalizedWhatsApp,
            numericAge,
            dob,
            anniversary || null,
            selectedPackage,
            selectedPackage === "couple_stay" ? checkin : null,
            selectedPackage === "couple_stay" ? checkout : null,
            stayDays,
            totalAmount
        );

        const bookingId = Number(result.lastInsertRowid);

        const referenceNumber =
            `LSR-${year}-${String(bookingId).padStart(5, "0")}`;

        db.prepare(`
            UPDATE bookings SET ref_number = ? WHERE id = ?
        `).run(referenceNumber, bookingId);

        let whatsappResult;

        try {
            whatsappResult = await sendGuestWhatsAppConfirmation({
                phoneNumber: normalizedWhatsApp,
                fullName: fullName.trim(),
                referenceNumber,
                selectedPackage,
                checkin: selectedPackage === "couple_stay" ? checkin : null,
                checkout: selectedPackage === "couple_stay" ? checkout : null,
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
            message: "Enquiry saved successfully.",
            referenceNumber,
            totalAmount,
            whatsappSent: whatsappResult.sent,
            whatsappConfigured: whatsappResult.configured,
            whatsappMessage: whatsappResult.message
        });

    } catch (error) {
        console.error("Booking error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to save enquiry."
        });
    }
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
        "Contacted",
        "Confirmed",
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

    res.json({
        success: true,
        message: "Status updated."
    });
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

            const ticketNumber = booking.ticket_number ||
                `LSR-TKT-${new Date().getFullYear()}-${String(booking.id).padStart(6, "0")}`;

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

            const updatedBooking = db.prepare(
                "SELECT * FROM bookings WHERE id = ?"
            ).get(id);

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
            const bookings = db.prepare(`
                SELECT
                    ref_number,
                    full_name,
                    whatsapp,
                    age,
                    dob,
                    anniversary,
                    package,
                    checkin,
                    checkout,
                    stay_days,
                    total_amount,
                    status,
                    ticket_number,
                    payment_collected_at,
                    ticket_whatsapp_sent,
                    created_at
                FROM bookings
                ORDER BY id DESC
            `).all();

            const workbook = new ExcelJS.Workbook();
            const sheet = workbook.addWorksheet("Booking Enquiries");

            sheet.columns = [
                { header: "Reference Number", key: "ref_number", width: 24 },
                { header: "Guest Name", key: "full_name", width: 25 },
                { header: "WhatsApp", key: "whatsapp", width: 18 },
                { header: "Age", key: "age", width: 10 },
                { header: "DOB", key: "dob", width: 15 },
                { header: "Anniversary", key: "anniversary", width: 15 },
                { header: "Package", key: "package", width: 20 },
                { header: "Check-in", key: "checkin", width: 15 },
                { header: "Check-out", key: "checkout", width: 15 },
                { header: "Stay Days", key: "stay_days", width: 12 },
                { header: "Total Amount (INR)", key: "total_amount", width: 20 },
                { header: "Status", key: "status", width: 20 },
                { header: "Ticket Number", key: "ticket_number", width: 25 },
                { header: "Payment Collected At", key: "payment_collected_at", width: 22 },
                { header: "Ticket WhatsApp Sent", key: "ticket_whatsapp_sent", width: 20 },
                { header: "Created At", key: "created_at", width: 22 }
            ];

            sheet.addRows(bookings);

            sheet.getRow(1).font = { bold: true };
            sheet.views = [{ state: "frozen", ySplit: 1 }];

            sheet.autoFilter = {
                from: "A1",
                to: "P1"
            };

            res.setHeader(
                "Content-Type",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            );

            res.setHeader(
                "Content-Disposition",
                'attachment; filename="Lords_Sahyadri_Booking_Enquiries.xlsx"'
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
