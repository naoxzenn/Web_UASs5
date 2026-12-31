import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PartnerStatus,
  PartnerVerificationStatus,
  UserRole,
} from '@prisma/client';
import { v2 as cloudinary } from 'cloudinary';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { PrismaService } from '../../database/prisma.service.js';
import {
  UploadSignatureContext,
  type GenerateUploadSignatureDto,
} from './dto/media.dto.js';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
]);
const ALLOWED_FORMATS = ['jpg', 'jpeg', 'png', 'webp', 'avif'] as const;
const ALLOWED_FORMAT_SET = new Set<string>(ALLOWED_FORMATS);
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
const ROOT_FOLDER = 'voyage-de-bloom';

export interface UploadedFileInput {
  mimetype: string;
  size: number;
  buffer: Buffer;
  originalname?: string;
}

export interface UploadedImageResult {
  url: string;
  publicId: string;
  width?: number;
  height?: number;
  format?: string;
  bytes?: number;
}

export interface VerifiedCloudinaryAsset {
  publicId: string;
  secureUrl: string;
  format: string;
  width?: number;
  height?: number;
  fileSize?: number;
}

interface CloudinaryResourceResponse {
  public_id: string;
  secure_url: string;
  resource_type?: string;
  format?: string;
  width?: number;
  height?: number;
  bytes?: number;
  asset_folder?: string;
  created_at?: string;
}

@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);
  private readonly configured: boolean;
  private readonly cloudName?: string;
  private readonly apiKey?: string;
  private readonly apiSecret?: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.cloudName = this.configService.get<string>('cloudinary.cloudName');
    this.apiKey = this.configService.get<string>('cloudinary.apiKey');
    this.apiSecret = this.configService.get<string>('cloudinary.apiSecret');

    this.configured = Boolean(this.cloudName && this.apiKey && this.apiSecret);
    if (this.configured) {
      cloudinary.config({
        cloud_name: this.cloudName,
        api_key: this.apiKey,
        api_secret: this.apiSecret,
        secure: true,
      });
    }
  }

  private assertConfigured(): void {
    if (!this.configured || !this.cloudName || !this.apiKey || !this.apiSecret) {
      throw new ServiceUnavailableException(
        'Cloudinary media storage is not configured',
      );
    }
  }

  private async getActivePartner(userId: string) {
    const partner = await this.prisma.partner.findUnique({
      where: { userId },
    });
    if (!partner) {
      throw new ForbiddenException('Partner profile is required');
    }
    if (
      partner.status !== PartnerStatus.ACTIVE ||
      partner.verificationStatus === PartnerVerificationStatus.SUSPENDED
    ) {
      throw new ForbiddenException(
        'Suspended or inactive partner cannot manage media',
      );
    }
    return partner;
  }

  private sanitizePublicId(publicId: string): string {
    const trimmed = publicId.trim();
    if (!trimmed || trimmed.includes('..') || trimmed.startsWith('/')) {
      throw new BadRequestException('Invalid Cloudinary publicId');
    }
    if (!trimmed.startsWith(`${ROOT_FOLDER}/`)) {
      throw new ForbiddenException(
        `publicId must reside inside the ${ROOT_FOLDER}/ folder`,
      );
    }
    return trimmed;
  }

  private async assertAssetOwnership(
    user: AuthenticatedUser,
    publicId: string,
  ): Promise<string> {
    const cleanId = this.sanitizePublicId(publicId);

    if (user.role === UserRole.ADMIN) {
      return cleanId;
    }

    if (cleanId.startsWith(`${ROOT_FOLDER}/users/${user.id}/`)) {
      return cleanId;
    }

    if (
      user.role === UserRole.PARTNER &&
      (cleanId.startsWith(`${ROOT_FOLDER}/listings/`) ||
        cleanId.startsWith(`${ROOT_FOLDER}/partners/`))
    ) {
      const partner = await this.getActivePartner(user.id);
      if (
        cleanId.startsWith(`${ROOT_FOLDER}/listings/${partner.id}/`) ||
        cleanId.startsWith(`${ROOT_FOLDER}/partners/${partner.id}/`)
      ) {
        return cleanId;
      }
    }

    throw new ForbiddenException('You do not have permission to access this media asset');
  }

  validateImageFile(file: UploadedFileInput | undefined): UploadedFileInput {
    if (!file) {
      throw new BadRequestException('Image file is required');
    }
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException(
        'Unsupported image type. Allowed: JPEG, PNG, WEBP, AVIF',
      );
    }
    if (file.size > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException('Image file size must not exceed 5 MB');
    }
    return file;
  }

  async generateUploadSignature(
    user: AuthenticatedUser,
    dto: GenerateUploadSignatureDto,
  ) {
    this.assertConfigured();

    let folder: string;
    if (dto.context === UploadSignatureContext.LISTING) {
      if (user.role !== UserRole.PARTNER) {
        throw new ForbiddenException('Only partners can sign listing uploads');
      }
      if (!dto.listingId) {
        throw new BadRequestException(
          'listingId is required when context is LISTING',
        );
      }
      const partner = await this.getActivePartner(user.id);
      const listing = await this.prisma.listing.findUnique({
        where: { id: dto.listingId },
        select: { id: true, partnerId: true },
      });
      if (!listing) {
        throw new NotFoundException('Listing not found');
      }
      if (listing.partnerId !== partner.id) {
        throw new ForbiddenException('You do not own this listing');
      }
      folder = `${ROOT_FOLDER}/listings/${partner.id}/${listing.id}`;
    } else if (dto.context === UploadSignatureContext.PARTNER) {
      if (user.role !== UserRole.PARTNER) {
        throw new ForbiddenException('Only partners can sign partner uploads');
      }
      const partner = await this.getActivePartner(user.id);
      folder = `${ROOT_FOLDER}/partners/${partner.id}`;
    } else {
      folder = `${ROOT_FOLDER}/users/${user.id}`;
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const allowedFormatsStr = ALLOWED_FORMATS.join(',');
    const paramsToSign: Record<string, string | number> = {
      allowed_formats: allowedFormatsStr,
      folder,
      timestamp,
    };

    const signature = cloudinary.utils.api_sign_request(
      paramsToSign,
      this.apiSecret!,
    );

    return {
      signature,
      timestamp,
      folder,
      cloudName: this.cloudName!,
      apiKey: this.apiKey!,
      resourceType: 'image',
      allowedFormats: [...ALLOWED_FORMATS],
      maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
    };
  }

  async uploadImage(
    file: UploadedFileInput | undefined,
    user?: AuthenticatedUser,
  ): Promise<UploadedImageResult> {
    const validFile = this.validateImageFile(file);
    this.assertConfigured();

    const folder = user
      ? `${ROOT_FOLDER}/users/${user.id}`
      : `${ROOT_FOLDER}/general`;

    return new Promise<UploadedImageResult>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder,
          resource_type: 'image',
          allowed_formats: [...ALLOWED_FORMATS],
          transformation: [{ quality: 'auto', fetch_format: 'auto' }],
        },
        (error, result) => {
          if (error || !result) {
            reject(
              new ServiceUnavailableException(
                error?.message ?? 'Cloudinary upload failed',
              ),
            );
            return;
          }
          resolve({
            url: result.secure_url,
            publicId: result.public_id,
            width: result.width,
            height: result.height,
            format: result.format,
            bytes: result.bytes,
          });
        },
      );
      stream.end(validFile.buffer);
    });
  }

  async getAssetInfo(user: AuthenticatedUser, publicId: string) {
    this.assertConfigured();
    const cleanId = await this.assertAssetOwnership(user, publicId);

    try {
      const resource = (await cloudinary.api.resource(cleanId, {
        resource_type: 'image',
      })) as CloudinaryResourceResponse;

      return {
        publicId: resource.public_id,
        secureUrl: resource.secure_url,
        resourceType: resource.resource_type ?? 'image',
        format: resource.format,
        width: resource.width,
        height: resource.height,
        fileSize: resource.bytes,
        folder: resource.asset_folder,
        createdAt: resource.created_at,
      };
    } catch (error: unknown) {
      const errObj = error as { http_code?: number; error?: { http_code?: number } };
      const code = errObj?.http_code ?? errObj?.error?.http_code;
      if (code === 404) {
        throw new NotFoundException('Media asset not found in Cloudinary');
      }
      throw new ServiceUnavailableException('Failed to retrieve media asset metadata');
    }
  }

  async deleteAsset(user: AuthenticatedUser, publicId: string) {
    this.assertConfigured();
    const cleanId = await this.assertAssetOwnership(user, publicId);

    const activeRefs = await this.prisma.listingImage.count({
      where: { publicId: cleanId },
    });
    if (activeRefs > 0) {
      throw new ConflictException(
        'Media asset is still attached to a listing; remove it from the listing first',
      );
    }

    try {
      const res = (await cloudinary.uploader.destroy(cleanId, {
        resource_type: 'image',
        invalidate: true,
      })) as { result?: string };

      if (res.result === 'not found') {
        return { deleted: false, notFound: true, publicId: cleanId };
      }
      return { deleted: res.result === 'ok', notFound: false, publicId: cleanId };
    } catch (error) {
      this.logger.warn(
        `Cloudinary destroy failed for ${cleanId}: ${error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
      throw new ServiceUnavailableException('Failed to delete media asset from Cloudinary');
    }
  }

  async deleteImage(publicId: string): Promise<{ deleted: boolean }> {
    const cleanId = this.sanitizePublicId(publicId);
    this.assertConfigured();

    const activeRefs = await this.prisma.listingImage.count({
      where: { publicId: cleanId },
    });
    if (activeRefs > 0) {
      throw new ConflictException(
        'Media asset is still attached to a listing; remove it from the listing first',
      );
    }

    const res = (await cloudinary.uploader.destroy(cleanId, {
      resource_type: 'image',
      invalidate: true,
    })) as { result?: string };
    return { deleted: res.result === 'ok' };
  }

  async verifyAndFetchListingAsset(
    partnerId: string,
    listingId: string,
    publicId: string,
    providedUrl?: string,
  ): Promise<VerifiedCloudinaryAsset> {
    this.assertConfigured();
    const cleanId = this.sanitizePublicId(publicId);

    const expectedPrefix = `${ROOT_FOLDER}/listings/${partnerId}/${listingId}/`;
    if (!cleanId.startsWith(expectedPrefix)) {
      throw new ForbiddenException(
        `Asset publicId must belong to ${expectedPrefix}`,
      );
    }

    if (providedUrl) {
      let parsed: URL;
      try {
        parsed = new URL(providedUrl);
      } catch {
        throw new BadRequestException('Invalid provided image URL');
      }
      if (
        parsed.protocol !== 'https:' ||
        parsed.hostname !== 'res.cloudinary.com' ||
        !parsed.pathname.startsWith(`/${this.cloudName}/`)
      ) {
        throw new BadRequestException(
          'Provided image URL must be a valid HTTPS Cloudinary URL for this cloud',
        );
      }
    }

    let resource: CloudinaryResourceResponse;
    try {
      resource = (await cloudinary.api.resource(cleanId, {
        resource_type: 'image',
      })) as CloudinaryResourceResponse;
    } catch (error: unknown) {
      const errObj = error as { http_code?: number; error?: { http_code?: number } };
      const code = errObj?.http_code ?? errObj?.error?.http_code;
      if (code === 404) {
        throw new BadRequestException(
          'Uploaded asset was not found on Cloudinary; upload via signed URL first',
        );
      }
      throw new ServiceUnavailableException(
        'Unable to verify asset metadata with Cloudinary',
      );
    }

    if (resource.resource_type && resource.resource_type !== 'image') {
      throw new BadRequestException('Uploaded asset must be an image');
    }
    const fmt = (resource.format ?? '').toLowerCase();
    if (!ALLOWED_FORMAT_SET.has(fmt)) {
      throw new BadRequestException(
        `Unsupported image format "${fmt}". Allowed: ${ALLOWED_FORMATS.join(', ')}`,
      );
    }
    if (resource.bytes && resource.bytes > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException('Image file size must not exceed 5 MB');
    }

    return {
      publicId: resource.public_id,
      secureUrl: resource.secure_url,
      format: fmt,
      width: resource.width,
      height: resource.height,
      fileSize: resource.bytes,
    };
  }

  async safeDeleteCloudinaryImage(publicId: string): Promise<void> {
    if (!this.configured) {
      return;
    }
    try {
      await cloudinary.uploader.destroy(publicId, {
        resource_type: 'image',
        invalidate: true,
      });
    } catch (error) {
      this.logger.warn(
        `Non-fatal Cloudinary cleanup error for ${publicId}: ${error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
    }
  }
}
