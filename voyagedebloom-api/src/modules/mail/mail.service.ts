import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly resend: Resend | null;
  private readonly mailFrom: string;
  private readonly frontendUrl: string;
  private readonly nodeEnv: string;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('resend.apiKey');
    this.mailFrom =
      this.configService.get<string>('resend.mailFrom') ??
      'Voyage de Bloom <noreply@voyagedebloom.com>';
    this.frontendUrl =
      this.configService.get<string>('frontendUrl') ?? 'http://localhost:3000';
    this.nodeEnv =
      this.configService.get<string>('nodeEnv') ?? 'development';

    this.resend = apiKey ? new Resend(apiKey) : null;
  }

  isConfigured(): boolean {
    return this.resend !== null;
  }

  async sendEmail(
    options: SendMailOptions,
  ): Promise<{ sent: boolean; error?: string }> {
    if (!this.resend) {
      const msg = `Resend is not configured (RESEND_API_KEY missing). Skipping email "${options.subject}" to ${options.to}`;
      if (this.nodeEnv === 'production') {
        this.logger.error(msg);
      } else {
        this.logger.warn(msg);
      }
      return { sent: false, error: 'RESEND_API_KEY is not configured' };
    }

    try {
      const result = await this.resend.emails.send({
        from: this.mailFrom,
        to: options.to,
        subject: options.subject,
        html: options.html,
      });

      if (result.error) {
        this.logger.error(
          `Resend error sending "${options.subject}" to ${options.to}: ${result.error.message}`,
        );
        return {
          sent: false,
          error: result.error.message.slice(0, 500),
        };
      }

      return { sent: true };
    } catch (error) {
      const errMsg =
        error instanceof Error ? error.message.slice(0, 500) : String(error);
      this.logger.error(
        `Failed to send email "${options.subject}" to ${options.to}`,
        error instanceof Error ? error.stack : String(error),
      );
      return { sent: false, error: errMsg };
    }
  }

  async sendEmailVerification(
    to: string,
    fullName: string,
    token: string,
  ): Promise<{ sent: boolean }> {
    const verifyUrl = `${this.frontendUrl}/auth/verify-email?token=${encodeURIComponent(token)}`;
    return this.sendEmail({
      to,
      subject: 'Verify your Voyage de Bloom account',
      html: this.wrapLayout(
        'Verify your email address',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>Welcome to <strong>Voyage de Bloom</strong> — Every Journey, A New Bloom.</p>
         <p>Please verify your email address by clicking the link below (valid for 24 hours):</p>
         <p><a href="${verifyUrl}">Verify Email Address</a></p>`,
      ),
    });
  }

  async sendWelcomeEmail(
    to: string,
    fullName: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to,
      subject: 'Welcome to Voyage de Bloom',
      html: this.wrapLayout(
        'Welcome to Voyage de Bloom',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>Your account is now verified and ready. Explore curated stays, tours, and transportation across Indonesia.</p>
         <p><a href="${this.frontendUrl}">Start Exploring</a></p>`,
      ),
    });
  }

  async sendPasswordReset(
    to: string,
    fullName: string,
    token: string,
  ): Promise<{ sent: boolean }> {
    const resetUrl = `${this.frontendUrl}/auth/reset-password?token=${encodeURIComponent(token)}`;
    return this.sendEmail({
      to,
      subject: 'Reset your Voyage de Bloom password',
      html: this.wrapLayout(
        'Password Reset Request',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>We received a request to reset your password. Use the link below (valid for 1 hour):</p>
         <p><a href="${resetUrl}">Reset Password</a></p>
         <p>If you did not request this, you can safely ignore this email.</p>`,
      ),
    });
  }

  async sendBookingConfirmation(
    to: string,
    fullName: string,
    bookingCode: string,
    listingTitle: string,
    dpAmount: string,
    remainingAmount: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to,
      subject: `Booking Confirmed: ${bookingCode}`,
      html: this.wrapLayout(
        'Your Booking is Confirmed',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>Your booking <strong>${this.escapeHtml(bookingCode)}</strong> for <strong>${this.escapeHtml(listingTitle)}</strong> is confirmed.</p>
         <ul>
           <li>Down Payment (DP) Paid: IDR ${this.escapeHtml(dpAmount)}</li>
           <li>Remaining Balance (pay directly to partner): IDR ${this.escapeHtml(remainingAmount)}</li>
         </ul>`,
      ),
    });
  }

  async sendPaymentConfirmation(
    to: string,
    fullName: string,
    bookingCode: string,
    amount: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to,
      subject: `DP Payment Received: ${bookingCode}`,
      html: this.wrapLayout(
        'Down Payment Received',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>We have received your Down Payment of <strong>IDR ${this.escapeHtml(amount)}</strong> for booking <strong>${this.escapeHtml(bookingCode)}</strong>.</p>`,
      ),
    });
  }

  async sendPartnerNewBookingNotification(
    operationalEmail: string,
    businessName: string,
    bookingCode: string,
    listingTitle: string,
    confirmationType: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to: operationalEmail,
      subject: `New Booking (${bookingCode}) — ${listingTitle}`,
      html: this.wrapLayout(
        'New Booking Received',
        `<p>Hello ${this.escapeHtml(businessName)},</p>
         <p>You have a new <strong>${this.escapeHtml(confirmationType)}</strong> booking <strong>${this.escapeHtml(bookingCode)}</strong> for <strong>${this.escapeHtml(listingTitle)}</strong>.</p>
         <p>Please check your Partner Dashboard for details.</p>`,
      ),
    });
  }

  async sendBookingStatusNotification(
    to: string,
    fullName: string,
    bookingCode: string,
    newStatus: string,
    reason?: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to,
      subject: `Booking ${bookingCode} Update: ${newStatus}`,
      html: this.wrapLayout(
        'Booking Status Updated',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>Your booking <strong>${this.escapeHtml(bookingCode)}</strong> status is now <strong>${this.escapeHtml(newStatus)}</strong>.</p>
         ${reason ? `<p>Note: ${this.escapeHtml(reason)}</p>` : ''}`,
      ),
    });
  }

  async sendRefundStatusNotification(
    to: string,
    fullName: string,
    bookingCode: string,
    amount: string,
    currency: string,
    statusLabel: string,
    reason?: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to,
      subject: `Refund ${statusLabel}: ${bookingCode}`,
      html: this.wrapLayout(
        `Refund ${statusLabel}`,
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>Your refund of <strong>${this.escapeHtml(currency)} ${this.escapeHtml(amount)}</strong> for booking <strong>${this.escapeHtml(bookingCode)}</strong> is now <strong>${this.escapeHtml(statusLabel)}</strong>.</p>
         ${reason ? `<p>Details: ${this.escapeHtml(reason)}</p>` : ''}`,
      ),
    });
  }

  async sendPartnerApplicationStatusNotification(
    to: string,
    fullName: string | null,
    businessName: string,
    approved: boolean,
    reason?: string,
  ): Promise<{ sent: boolean }> {
    const greeting = fullName?.trim()
      ? `<p>Hello ${this.escapeHtml(fullName.trim())},</p>`
      : '<p>Hello,</p>';
    return this.sendEmail({
      to,
      subject: approved
        ? `Partner Application Approved: ${businessName}`
        : `Partner Application Update: ${businessName}`,
      html: this.wrapLayout(
        approved
          ? 'Welcome as a Voyage de Bloom Partner'
          : 'Partner Application Rejected',
        `${greeting}
         <p>Your partner application for <strong>${this.escapeHtml(businessName)}</strong> has been <strong>${approved ? 'APPROVED' : 'REJECTED'}</strong>.</p>
         ${reason ? `<p>Reason: ${this.escapeHtml(reason)}</p>` : ''}`,
      ),
    });
  }

  async sendListingModerationNotification(
    to: string,
    businessName: string,
    listingTitle: string,
    approved: boolean,
    notes?: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to,
      subject: approved
        ? `Listing Published: ${listingTitle}`
        : `Listing Moderation Update: ${listingTitle}`,
      html: this.wrapLayout(
        approved ? 'Listing Approved & Published' : 'Listing Needs Attention',
        `<p>Hello ${this.escapeHtml(businessName)},</p>
         <p>Your listing <strong>${this.escapeHtml(listingTitle)}</strong> has been <strong>${approved ? 'PUBLISHED' : 'REJECTED'}</strong>.</p>
         ${notes ? `<p>Moderation notes: ${this.escapeHtml(notes)}</p>` : ''}`,
      ),
    });
  }

  async sendReviewReplyNotification(
    to: string,
    fullName: string,
    listingTitle: string,
    partnerReply: string,
  ): Promise<{ sent: boolean }> {
    return this.sendEmail({
      to,
      subject: `New reply to your review on ${listingTitle}`,
      html: this.wrapLayout(
        'Partner Replied to Your Review',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>The partner for <strong>${this.escapeHtml(listingTitle)}</strong> replied to your review:</p>
         <blockquote style="border-left: 3px solid #0f766e; padding-left: 12px; color: #374151;">${this.escapeHtml(partnerReply)}</blockquote>`,
      ),
    });
  }

  async sendBookingPaymentReminder(
    to: string,
    fullName: string,
    bookingCode: string,
    listingTitle: string,
    dpAmount: string,
    currency: string,
    minutesRemaining: number,
    paymentDeadlineIso: string,
  ): Promise<{ sent: boolean; error?: string }> {
    return this.sendEmail({
      to,
      subject: `Payment Reminder (${minutesRemaining}m left): ${bookingCode}`,
      html: this.wrapLayout(
        'Complete Your Down Payment',
        `<p>Hello ${this.escapeHtml(fullName)},</p>
         <p>Your booking <strong>${this.escapeHtml(bookingCode)}</strong> for <strong>${this.escapeHtml(listingTitle)}</strong> is waiting for Down Payment.</p>
         <ul>
           <li>Down Payment Due: <strong>${this.escapeHtml(currency)} ${this.escapeHtml(dpAmount)}</strong></li>
           <li>Time Remaining: approximately <strong>${minutesRemaining} minute(s)</strong></li>
           <li>Payment Deadline (UTC): ${this.escapeHtml(paymentDeadlineIso)}</li>
         </ul>
         <p>Please complete your payment before the deadline so your booking does not expire automatically.</p>`,
      ),
    });
  }

  private wrapLayout(heading: string, bodyHtml: string): string {
    return `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1f2937;">
        <h2 style="color: #0f766e;">Voyage de Bloom</h2>
        <h3>${this.escapeHtml(heading)}</h3>
        ${bodyHtml}
        <hr style="margin-top: 24px; border: none; border-top: 1px solid #e5e7eb;" />
        <p style="font-size: 12px; color: #6b7280;">Every Journey, A New Bloom.</p>
      </div>
    `;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}
