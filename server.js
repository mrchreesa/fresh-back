const express = require('express');
const cors = require('cors');
const nodemailer = require('nodemailer');
const { FormError, enquiry, saveLead } = require('./lead-capture');
const { spamProtection } = require('./spam-protection');
require('dotenv').config();
// Create express app
const app = express();

// CORS configuration
app.use(cors({
    origin: process.env.NODE_ENV === 'production' 
        ? [
            'https://freshandclean.co.uk',
            'https://www.freshandclean.co.uk',
            'https://fresh-front.vercel.app'
          ]
        : ['http://localhost:5500', 'http://127.0.0.1:5501', 'http://localhost:3000'],
    methods: ['POST', 'OPTIONS'],  // Only allow POST since it's just a form submission
    allowedHeaders: ['Content-Type', 'Accept'],
    credentials: true
}));

// Vercel sits behind a proxy; trust it so req.ip is the visitor's IP.
app.set('trust proxy', true);

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const senderAddress = process.env.MAIL_FROM || process.env.EMAIL_USER;
const recipientAddress = process.env.MAIL_TO || process.env.EMAIL_USER;

// Create transporter
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASSWORD
    }
});

// Test route
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
});

// Form submission route
app.post('/submit-form', spamProtection(), async (req, res) => {
    let submission;
    try {
        submission = enquiry(req.body);
        const stored = await saveLead(submission);
        if (stored.duplicate) return res.status(200).json({ success: true });
    } catch (error) {
        if (error instanceof FormError) return res.status(400).json({ success: false, message: error.message });
        console.error('Enquiry could not be saved');
        return res.status(503).json({ success: false, message: 'Unable to save your enquiry. Please try again.' });
    }

    const formData = submission.fields;
    try {
        // Setup email data
        const mailOptions = {
            from: senderAddress,
            to: recipientAddress,
            replyTo: formData.Email,
            subject: 'New Enquiry by ' + formData.Name,
            text: `
                New Enquiry Received:
                
                Full Name: ${formData.Name}
                Phone Number: ${formData['Phone-Number']}
                Address: ${formData.Adress}
                Email: ${formData.Email}
                Requested Service: ${formData['Requested-service']}
                Preferred Date: ${formData['Day-of-service']}
                Additional Notes: ${formData.Message || 'None provided'}
                
                Submitted on: ${submission.submittedAt}
            `
        };

        // Send email
        await transporter.sendMail(mailOptions);
        
    } catch (error) {
        // The enquiry is already durable and visible in WebM8. A notification
        // failure must not prompt the visitor to create a second enquiry.
        console.error('Enquiry saved; email notification failed');
    }
    res.status(200).json({ success: true, message: 'Enquiry saved successfully' });
});

// Error handling
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ error: 'Something broke!' });
});

// Start the server if this file is run directly
if (require.main === module) {
    const PORT = process.env.PORT || 3001;
    app.listen(PORT, () => {
        console.log(`Server is running on port ${PORT}`);
    });
}

// Export the app
module.exports = app;
