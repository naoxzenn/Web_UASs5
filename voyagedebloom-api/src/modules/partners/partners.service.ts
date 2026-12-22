import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PartnerApplicationStatus } from '@prisma/client';
import { toSlug } from '../../common/utils/slug.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  CreatePartnerApplicationDto,
  UpdatePartnerProfileDto,
} from './dto/partner.dto.js';

@Injectable()
export class PartnersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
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
        operationalEmail: dto.operationalEmail.trim().toLowerCase(),
        phone: dto.phone.trim(),
        address: dto.address.trim(),
        city: dto.city.trim(),
        country: dto.country?.trim() ?? 'Indonesia',
        taxId: dto.taxId?.trim() ?? null,
        legalDocUrl: dto.legalDocUrl ?? null,
        description: dto.description?.trim() ?? null,
      },
    });

    await this.auditService.log({
      actorId: userId,
      action: 'PARTNER_APPLICATION_SUBMITTED',
      entityType: 'PartnerApplication',
      entityId: application.id,
      newValues: { businessName: application.businessName },
    });

    return application;
  }

  async getMyApplications(userId: string) {
    return this.prisma.partnerApplication.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getMyPartnerProfile(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new NotFoundException('Partner profile not found');
    }
    return partner;
  }

  async updateMyPartnerProfile(userId: string, dto: UpdatePartnerProfileDto) {
    const partner = await this.getMyPartnerProfile(userId);
    if (
      dto.businessName !== undefined &&
      dto.businessName.trim().length === 0
    ) {
      throw new BadRequestException('Business name cannot be empty');
    }

    return this.prisma.partner.update({
      where: { id: partner.id },
      data: {
        ...(dto.businessName !== undefined
          ? { businessName: dto.businessName.trim() }
          : {}),
        ...(dto.operationalEmail !== undefined
          ? { operationalEmail: dto.operationalEmail.trim().toLowerCase() }
          : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone.trim() } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() } : {}),
        ...(dto.city !== undefined ? { city: dto.city.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description.trim() }
          : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
      },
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
