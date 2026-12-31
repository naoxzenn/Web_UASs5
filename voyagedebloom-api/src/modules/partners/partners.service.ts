import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  NotificationType,
  PartnerApplicationStatus,
  PartnerStatus,
  PartnerVerificationStatus,
  PublicationStatus,
} from '@prisma/client';
import { toSlug } from '../../common/utils/slug.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  CreatePartnerApplicationDto,
  UpdatePartnerApplicationDto,
  UpdatePartnerProfileDto,
} from './dto/partner.dto.js';

@Injectable()
export class PartnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly notificationsService: NotificationsService,
  ) {}

  async applyAsPartner(userId: string, dto: CreatePartnerApplicationDto) {
    const existingPartner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (existingPartner) {
      throw new ConflictException('User is already registered as a partner');
    }

    const pendingApp = await this.prisma.partnerApplication.findFirst({
      where: { userId, status: PartnerApplicationStatus.PENDING },
    });
    if (pendingApp) {
      throw new ConflictException(
        'You already have a pending partner application',
      );
    }

    const application = await this.prisma.partnerApplication.create({
      data: {
        userId,
        businessName: dto.businessName.trim(),
        businessType: dto.businessType,
        contactPerson: dto.contactPerson.trim(),
        operationalEmail: dto.operationalEmail.trim().toLowerCase(),
        phone: dto.phone.trim(),
        address: dto.address.trim(),
        city: dto.city.trim(),
        province: dto.province.trim(),
        country: dto.country?.trim() ?? 'Indonesia',
        taxId: dto.taxId?.trim() ?? null,
        legalDocUrl: dto.legalDocUrl ?? null,
        description: dto.description?.trim() ?? null,
      },
    });

    await this.auditService.log({
      actorId: userId,
      actorRole: 'CUSTOMER',
      action: 'PARTNER_APPLICATION_SUBMITTED',
      entityType: 'PartnerApplication',
      entityId: application.id,
      newValues: { businessName: application.businessName },
    });

    await this.notificationsService.create({
      userId,
      type: NotificationType.PARTNER_APPLICATION_SUBMITTED,
      title: 'Partner Application Submitted',
      message: `Your partner application for "${application.businessName}" has been received and is pending review.`,
      entityType: 'PartnerApplication',
      entityId: application.id,
      eventKey: `partner-app-submitted:${application.id}`,
      data: { businessName: application.businessName },
    });

    await this.notificationsService.notifyAdmins({
      type: NotificationType.PARTNER_APPLICATION_SUBMITTED,
      title: 'New Partner Application',
      message: `New partner application submitted for "${application.businessName}" (${application.city}, ${application.province}).`,
      entityType: 'PartnerApplication',
      entityId: application.id,
      eventKey: `partner-app-submitted:${application.id}`,
      data: { businessName: application.businessName },
    });

    return application;
  }

  async getMyApplications(userId: string) {
    return this.prisma.partnerApplication.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async updateRejectedApplication(
    userId: string,
    applicationId: string,
    dto: UpdatePartnerApplicationDto,
  ) {
    const application = await this.prisma.partnerApplication.findUnique({
      where: { id: applicationId },
    });
    if (!application) {
      throw new NotFoundException('Partner application not found');
    }
    if (application.userId !== userId) {
      throw new ForbiddenException(
        'You do not have permission to update this application',
      );
    }
    if (application.status !== PartnerApplicationStatus.REJECTED) {
      throw new BadRequestException(
        'Only REJECTED partner applications can be updated and resubmitted',
      );
    }

    const pendingApp = await this.prisma.partnerApplication.findFirst({
      where: {
        userId,
        status: PartnerApplicationStatus.PENDING,
        id: { not: applicationId },
      },
    });
    if (pendingApp) {
      throw new ConflictException(
        'You already have another pending partner application',
      );
    }

    const updated = await this.prisma.partnerApplication.update({
      where: { id: applicationId },
      data: {
        ...(dto.businessName !== undefined
          ? { businessName: dto.businessName.trim() }
          : {}),
        ...(dto.businessType !== undefined
          ? { businessType: dto.businessType }
          : {}),
        ...(dto.contactPerson !== undefined
          ? { contactPerson: dto.contactPerson.trim() }
          : {}),
        ...(dto.operationalEmail !== undefined
          ? { operationalEmail: dto.operationalEmail.trim().toLowerCase() }
          : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone.trim() } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() } : {}),
        ...(dto.city !== undefined ? { city: dto.city.trim() } : {}),
        ...(dto.province !== undefined
          ? { province: dto.province.trim() }
          : {}),
        ...(dto.country !== undefined ? { country: dto.country.trim() } : {}),
        ...(dto.taxId !== undefined ? { taxId: dto.taxId.trim() } : {}),
        ...(dto.legalDocUrl !== undefined
          ? { legalDocUrl: dto.legalDocUrl }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() }
          : {}),
        status: PartnerApplicationStatus.PENDING,
        reviewedBy: null,
        reviewedAt: null,
        rejectionReason: null,
      },
    });

    await this.auditService.log({
      actorId: userId,
      actorRole: 'CUSTOMER',
      action: 'PARTNER_APPLICATION_RESUBMITTED',
      entityType: 'PartnerApplication',
      entityId: applicationId,
    });

    await this.notificationsService.notifyAdmins({
      type: NotificationType.PARTNER_APPLICATION_SUBMITTED,
      title: 'Partner Application Resubmitted',
      message: `Partner application for "${updated.businessName}" has been updated and resubmitted for review.`,
      entityType: 'PartnerApplication',
      entityId: applicationId,
      eventKey: `partner-app-resubmitted:${applicationId}:${updated.updatedAt.getTime()}`,
      data: { businessName: updated.businessName },
    });

    return updated;
  }

  async getMyPartnerProfile(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new NotFoundException('Partner profile not found');
    }

    const listingGroups = await this.prisma.listing.groupBy({
      by: ['publicationStatus'],
      where: { partnerId: partner.id },
      _count: { _all: true },
    });

    const byStatus: Record<PublicationStatus, number> = {
      DRAFT: 0,
      PENDING_REVIEW: 0,
      PUBLISHED: 0,
      REJECTED: 0,
      ARCHIVED: 0,
    };
    let total = 0;
    for (const group of listingGroups) {
      byStatus[group.publicationStatus] = group._count._all;
      total += group._count._all;
    }

    return {
      ...partner,
      listingsSummary: {
        total,
        byStatus,
      },
    };
  }

  async updateMyPartnerProfile(userId: string, dto: UpdatePartnerProfileDto) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new NotFoundException('Partner profile not found');
    }
    if (
      partner.status === PartnerStatus.SUSPENDED ||
      partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
      throw new ForbiddenException(
        'Suspended partner cannot manage business profile',
      );
    }

    if (
      dto.businessName !== undefined &&
      dto.businessName.trim().length === 0
    ) {
      throw new BadRequestException('Business name cannot be empty');
    }

    const updated = await this.prisma.partner.update({
      where: { id: partner.id },
      data: {
        ...(dto.businessName !== undefined
          ? { businessName: dto.businessName.trim() }
          : {}),
        ...(dto.contactPerson !== undefined
          ? { contactPerson: dto.contactPerson.trim() }
          : {}),
        ...(dto.operationalEmail !== undefined
          ? { operationalEmail: dto.operationalEmail.trim().toLowerCase() }
          : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone.trim() } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() } : {}),
        ...(dto.city !== undefined ? { city: dto.city.trim() } : {}),
        ...(dto.province !== undefined
          ? { province: dto.province.trim() }
          : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() }
          : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
      },
    });

    await this.auditService.log({
      actorId: userId,
      actorRole: 'PARTNER',
      action: 'PARTNER_PROFILE_UPDATED',
      entityType: 'Partner',
      entityId: partner.id,
    });

    return updated;
  }

  async listActiveCancellationPolicies(userId: string) {
    const partner = await this.prisma.partner.findUnique({ where: { userId } });
    if (!partner) {
      throw new ForbiddenException('Partner profile required');
    }
    if (
      partner.status !== PartnerStatus.ACTIVE ||
      partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
      throw new ForbiddenException(
        'Suspended or inactive partner cannot access cancellation policies',
      );
    }

    return this.prisma.cancellationPolicy.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        description: true,
        freeCancelHoursBefore: true,
        refundPercentage: true,
        isDefault: true,
      },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    });
  }

  async generateUniqueSlug(businessName: string): Promise<string> {
    const candidate = toSlug(businessName, false);
    const existing = await this.prisma.partner.findUnique({
      where: { slug: candidate },
      select: { id: true },
    });
    return existing ? toSlug(businessName, true) : candidate;
  }
}
