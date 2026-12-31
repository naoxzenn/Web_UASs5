import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  EmailDeliveryStatus,
  Prisma,
  UserRole,
  UserStatus,
  type NotificationType,
} from '@prisma/client';
import { buildPaginatedResult } from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../database/prisma.service.js';
import type { NotificationListQueryDto } from './dto/notification.dto.js';

export interface CreateNotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  data?: Prisma.InputJsonValue;
  eventKey?: string;
  emailStatus?: EmailDeliveryStatus;
  emailNextRetryAt?: Date | null;
  entityType?: string;
  entityId?: string;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async create(
    input: CreateNotificationInput,
    tx?: Prisma.TransactionClient,
  ) {
    const client = tx ?? this.prisma;
    const cleanEventKey = input.eventKey?.trim() || null;

    try {
      return await client.notification.create({
        data: {
          userId: input.userId,
          type: input.type,
          title: input.title,
          message: input.message,
          ...(input.data !== undefined ? { data: input.data } : {}),
          eventKey: cleanEventKey,
          entityType: input.entityType ?? null,
          entityId: input.entityId ?? null,
        },
      });
    } catch (error) {
      if (
        cleanEventKey &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return client.notification.findFirst({
          where: { userId: input.userId, eventKey: cleanEventKey },
        });
      }
      throw error;
    }
  }

  async createIfAbsent(
    input: CreateNotificationInput & { eventKey: string },
    tx?: Prisma.TransactionClient,
  ): Promise<{ created: boolean }> {
    const client = tx ?? this.prisma;
    const cleanEventKey = input.eventKey.trim();
    try {
      await client.notification.create({
        data: {
          userId: input.userId,
          type: input.type,
          title: input.title,
          message: input.message,
          ...(input.data !== undefined ? { data: input.data } : {}),
          eventKey: cleanEventKey,
          ...(input.emailStatus !== undefined
            ? { emailStatus: input.emailStatus }
            : {}),
          ...(input.emailNextRetryAt !== undefined
            ? { emailNextRetryAt: input.emailNextRetryAt }
            : {}),
          entityType: input.entityType ?? null,
          entityId: input.entityId ?? null,
        },
      });
      return { created: true };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return { created: false };
      }
      throw error;
    }
  }

  async notifyAdmins(
    input: Omit<CreateNotificationInput, 'userId'>,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    const admins = await client.user.findMany({
      where: {
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
      },
      select: { id: true },
    });

    if (admins.length === 0) {
      this.logger.warn(
        `No ACTIVE ADMIN users found to receive notification "${input.title}"`,
      );
      return;
    }

    for (const admin of admins) {
      await this.create(
        {
          ...input,
          userId: admin.id,
          ...(input.eventKey
            ? { eventKey: `${input.eventKey}:admin:${admin.id}` }
            : {}),
        },
        tx,
      );
    }
  }

  async listForUser(userId: string, query: NotificationListQueryDto) {
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(query.type !== undefined ? { type: query.type } : {}),
      ...(query.isRead !== undefined ? { isRead: query.isRead } : {}),
    };

    const [items, total, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId, isRead: false } }),
    ]);

    return {
      ...buildPaginatedResult(items, total, query.page, query.limit),
      unreadCount,
    };
  }

  async getUnreadCount(userId: string) {
    const unreadCount = await this.prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { unreadCount };
  }

  async getDetailForUser(userId: string, notificationId: string) {
    const notification = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId },
    });
    if (!notification) {
      throw new NotFoundException('Notification not found');
    }
    return notification;
  }

  async markAsRead(userId: string, notificationId: string) {
    const existing = await this.prisma.notification.findFirst({
      where: { id: notificationId, userId },
    });
    if (!existing) {
      throw new NotFoundException('Notification not found');
    }

    if (existing.isRead) {
      return existing;
    }

    return this.prisma.notification.update({
      where: { id: notificationId },
      data: { isRead: true, readAt: new Date() },
    });
  }

  async markAllAsRead(userId: string) {
    const result = await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return { updatedCount: result.count };
  }

  async deleteOneForUser(userId: string, notificationId: string) {
    const result = await this.prisma.notification.deleteMany({
      where: { id: notificationId, userId },
    });
    if (result.count !== 1) {
      throw new NotFoundException('Notification not found');
    }
    return { deleted: true, id: notificationId };
  }

  async deleteAllForUser(userId: string) {
    const result = await this.prisma.notification.deleteMany({
      where: { userId },
    });
    return { deletedCount: result.count };
  }
}
