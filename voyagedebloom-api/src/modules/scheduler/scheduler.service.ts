import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  BookingStatus,
  EmailDeliveryStatus,
  NotificationType,
  PaymentStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service.js';
import { BookingsService } from '../bookings/bookings.service.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

type ReminderStage = 'SOON_15M' | 'FINAL_5M';

const REMINDER_WINDOW_MAX_MS = 15 * 60 * 1000;
const FINAL_REMINDER_THRESHOLD_MS = 5 * 60 * 1000;
const MAX_EMAIL_ATTEMPTS = 5;
const BASE_EMAIL_BACKOFF_MS = 30 * 1000; // 30s -> 60s -> 120s -> 240s
const EMAIL_PROCESSING_LOCK_TTL_MS = 2 * 60 * 1000;

@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);
  private isSendingReminders = false;
  private isDeliveringEmails = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly bookingsService: BookingsService,
    private readonly notificationsService: NotificationsService,
    private readonly mailService: MailService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, {
    name: 'booking-expiration',
    timeZone: 'UTC',
    waitForCompletion: true,
  })
  async handleBookingExpiration(): Promise<void> {
    if (process.env.NODE_ENV === 'test') {
      return;
    }

    try {
      const result = await this.bookingsService.expireOverdueBookings();
      if (
        result.expiredConfirmationCount > 0 ||
        result.expiredPaymentCount > 0
      ) {
        this.logger.log(
          `Booking expiration run completed: confirmationExpired=${result.expiredConfirmationCount}, paymentExpired=${result.expiredPaymentCount}`,
        );
      }
    } catch (error) {
      this.logger.error(
        'Booking expiration cron failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES, {
    name: 'booking-payment-reminder',
    timeZone: 'UTC',
    waitForCompletion: true,
  })
  async handlePaymentReminders(): Promise<void> {
    if (process.env.NODE_ENV === 'test' || this.isSendingReminders) {
      return;
    }

    this.isSendingReminders = true;
    const now = new Date();
    const windowEnd = new Date(now.getTime() + REMINDER_WINDOW_MAX_MS);

    let processed = 0;
    let queued = 0;
    let skipped = 0;
    let failed = 0;

    try {
      const candidates = await this.prisma.booking.findMany({
        where: {
          status: BookingStatus.PENDING_PAYMENT,
          paymentStatus: {
            in: [
              PaymentStatus.UNPAID,
              PaymentStatus.DP_PENDING,
              PaymentStatus.DP_FAILED,
            ],
          },
          paidAmount: { lte: 0 },
          paymentDeadline: {
            gt: now,
            lte: windowEnd,
          },
        },
        select: {
          id: true,
          bookingCode: true,
          customerId: true,
          dpAmount: true,
          currency: true,
          paymentDeadline: true,
        },
        orderBy: { paymentDeadline: 'asc' },
        take: 100,
      });

      for (const booking of candidates) {
        processed++;
        if (!booking.paymentDeadline) {
          skipped++;
          continue;
        }

        try {
          const remainingMs = booking.paymentDeadline.getTime() - now.getTime();
          if (remainingMs <= 0 || remainingMs > REMINDER_WINDOW_MAX_MS) {
            skipped++;
            continue;
          }

          const stage: ReminderStage =
            remainingMs <= FINAL_REMINDER_THRESHOLD_MS ? 'FINAL_5M' : 'SOON_15M';
          const minutesRemaining = Math.max(1, Math.ceil(remainingMs / 60_000));
          const eventKey = `booking-payment-reminder:${booking.id}:${stage}`;

          // Re-verify latest booking status immediately before queuing reminder
          const latest = await this.prisma.booking.findUnique({
            where: { id: booking.id },
            select: { status: true, paymentStatus: true, paidAmount: true },
          });
          if (
            !latest ||
            latest.status !== BookingStatus.PENDING_PAYMENT ||
            latest.paidAmount.gt(0) ||
            (latest.paymentStatus !== PaymentStatus.UNPAID &&
              latest.paymentStatus !== PaymentStatus.DP_PENDING &&
              latest.paymentStatus !== PaymentStatus.DP_FAILED)
          ) {
            skipped++;
            continue;
          }

          // Idempotent notification + durable PENDING email delivery record
          const { created } = await this.notificationsService.createIfAbsent({
            userId: booking.customerId,
            type: NotificationType.BOOKING_PAYMENT_REMINDER,
            title: 'Down Payment Reminder',
            message: `Complete your DP of ${booking.currency} ${booking.dpAmount.toString()} for booking ${booking.bookingCode} within ~${minutesRemaining} minute(s) to avoid expiration.`,
            entityType: 'Booking',
            entityId: booking.id,
            eventKey,
            emailStatus: EmailDeliveryStatus.PENDING,
            emailNextRetryAt: now,
            data: {
              bookingCode: booking.bookingCode,
              stage,
              minutesRemaining,
              paymentDeadline: booking.paymentDeadline.toISOString(),
            },
          });

          if (created) {
            queued++;
          } else {
            skipped++;
          }
        } catch (error) {
          failed++;
          this.logger.error(
            `Failed to queue payment reminder for booking ${booking.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (processed > 0) {
        this.logger.log(
          `Payment reminder queue run completed: processed=${processed}, queued=${queued}, skipped=${skipped}, failed=${failed}`,
        );
      }
    } catch (error) {
      this.logger.error(
        'Payment reminder queue cron failed',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.isSendingReminders = false;
    }

    // Trigger immediate delivery sweep for newly queued reminders
    await this.processPendingReminderEmails();
  }

  @Cron(CronExpression.EVERY_MINUTE, {
    name: 'booking-payment-reminder-delivery',
    timeZone: 'UTC',
    waitForCompletion: true,
  })
  async processPendingReminderEmails(): Promise<void> {
    if (process.env.NODE_ENV === 'test' || this.isDeliveringEmails) {
      return;
    }

    this.isDeliveringEmails = true;
    const now = new Date();
    const staleBefore = new Date(now.getTime() - EMAIL_PROCESSING_LOCK_TTL_MS);

    let claimedCount = 0;
    let sentCount = 0;
    let retriedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;

    try {
      const dueNotifications = await this.prisma.notification.findMany({
        where: {
          type: NotificationType.BOOKING_PAYMENT_REMINDER,
          emailAttempts: { lt: MAX_EMAIL_ATTEMPTS },
          OR: [
            {
              emailStatus: EmailDeliveryStatus.PENDING,
              OR: [
                { emailNextRetryAt: null },
                { emailNextRetryAt: { lte: now } },
              ],
            },
            {
              emailStatus: EmailDeliveryStatus.PROCESSING,
              emailProcessingAt: { lt: staleBefore },
            },
          ],
        },
        orderBy: { createdAt: 'asc' },
        take: 50,
      });

      for (const notif of dueNotifications) {
        const claimTime = new Date();
        // Atomic claim so multiple backend instances never deliver the same reminder concurrently
        const claim = await this.prisma.notification.updateMany({
          where: {
            id: notif.id,
            emailAttempts: { lt: MAX_EMAIL_ATTEMPTS },
            OR: [
              {
                emailStatus: EmailDeliveryStatus.PENDING,
                OR: [
                  { emailNextRetryAt: null },
                  { emailNextRetryAt: { lte: claimTime } },
                ],
              },
              {
                emailStatus: EmailDeliveryStatus.PROCESSING,
                emailProcessingAt: { lt: staleBefore },
              },
            ],
          },
          data: {
            emailStatus: EmailDeliveryStatus.PROCESSING,
            emailProcessingAt: claimTime,
            emailAttempts: { increment: 1 },
          },
        });

        if (claim.count !== 1) {
          continue;
        }
        claimedCount++;

        const attemptNumber = notif.emailAttempts + 1;

        try {
          if (!notif.entityId) {
            await this.markDeliveryTerminalFailure(
              notif.id,
              'Missing booking entityId on reminder notification',
            );
            skippedCount++;
            continue;
          }

          const booking = await this.prisma.booking.findUnique({
            where: { id: notif.entityId },
            select: {
              id: true,
              bookingCode: true,
              status: true,
              paymentStatus: true,
              paidAmount: true,
              dpAmount: true,
              currency: true,
              paymentDeadline: true,
              customer: { select: { email: true, fullName: true } },
              listing: { select: { title: true } },
            },
          });

          const currentNow = new Date();
          const isEligible =
            booking !== null &&
            booking.status === BookingStatus.PENDING_PAYMENT &&
            booking.paidAmount.lte(0) &&
            (booking.paymentStatus === PaymentStatus.UNPAID ||
              booking.paymentStatus === PaymentStatus.DP_PENDING ||
              booking.paymentStatus === PaymentStatus.DP_FAILED) &&
            booking.paymentDeadline !== null &&
            booking.paymentDeadline.getTime() > currentNow.getTime();

          if (!isEligible || !booking || !booking.paymentDeadline) {
            await this.markDeliveryTerminalFailure(
              notif.id,
              'Booking is no longer eligible for payment reminder (paid, cancelled, or expired)',
            );
            skippedCount++;
            continue;
          }

          const minutesRemaining = Math.max(
            1,
            Math.ceil(
              (booking.paymentDeadline.getTime() - currentNow.getTime()) /
                60_000,
            ),
          );

          const mailResult = await this.mailService.sendBookingPaymentReminder(
            booking.customer.email,
            booking.customer.fullName,
            booking.bookingCode,
            booking.listing.title,
            booking.dpAmount.toString(),
            booking.currency,
            minutesRemaining,
            booking.paymentDeadline.toISOString(),
          );

          if (mailResult.sent) {
            await this.prisma.notification.update({
              where: { id: notif.id },
              data: {
                emailStatus: EmailDeliveryStatus.SENT,
                emailSentAt: new Date(),
                emailProcessingAt: null,
                emailNextRetryAt: null,
                emailLastError: null,
              },
            });
            sentCount++;
          } else {
            const errMsg =
              mailResult.error ?? 'Email provider failed to deliver reminder';
            const exhausted = await this.scheduleEmailRetryOrFail(
              notif.id,
              attemptNumber,
              errMsg,
            );
            if (exhausted) {
              failedCount++;
            } else {
              retriedCount++;
            }
          }
        } catch (error) {
          const errMsg =
            error instanceof Error
              ? error.message.slice(0, 500)
              : 'Unexpected email delivery error';
          const exhausted = await this.scheduleEmailRetryOrFail(
            notif.id,
            attemptNumber,
            errMsg,
          );
          if (exhausted) {
            failedCount++;
          } else {
            retriedCount++;
          }
          this.logger.error(
            `Error delivering payment reminder email for notification ${notif.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (claimedCount > 0) {
        this.logger.log(
          `Payment reminder email delivery run: claimed=${claimedCount}, sent=${sentCount}, scheduledRetry=${retriedCount}, skipped=${skippedCount}, failed=${failedCount}`,
        );
      }
    } catch (error) {
      this.logger.error(
        'Payment reminder email delivery cron failed',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.isDeliveringEmails = false;
    }
  }

  private async markDeliveryTerminalFailure(
    notificationId: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.notification.update({
      where: { id: notificationId },
      data: {
        emailStatus: EmailDeliveryStatus.FAILED,
        emailProcessingAt: null,
        emailNextRetryAt: null,
        emailLastError: reason.slice(0, 500),
      },
    });
  }

  private async scheduleEmailRetryOrFail(
    notificationId: string,
    attemptNumber: number,
    errorMessage: string,
  ): Promise<boolean> {
    const sanitizedError = errorMessage.slice(0, 500);
    if (attemptNumber >= MAX_EMAIL_ATTEMPTS) {
      await this.markDeliveryTerminalFailure(notificationId, sanitizedError);
      return true;
    }

    const backoffMs = BASE_EMAIL_BACKOFF_MS * Math.pow(2, attemptNumber - 1);
    const nextRetryAt = new Date(Date.now() + backoffMs);

    await this.prisma.notification.update({
      where: { id: notificationId },
      data: {
        emailStatus: EmailDeliveryStatus.PENDING,
        emailProcessingAt: null,
        emailNextRetryAt: nextRetryAt,
        emailLastError: sanitizedError,
      },
    });
    return false;
  }
}
