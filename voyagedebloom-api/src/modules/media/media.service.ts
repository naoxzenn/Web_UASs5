import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
]);
const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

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

@Injectable()
export class MediaService {
  private readonly configured: boolean;

  constructor(private readonly configService: ConfigService) {
    const cloudName = this.configService.get<string>('cloudinary.cloudName');
    const apiKey = this.configService.get<string>('cloudinary.apiKey');
    const apiSecret = this.configService.get<string>('cloudinary.apiSecret');

    this.configured = Boolean(cloudName && apiKey && apiSecret);
    if (this.configured) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
      });
    }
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

  async uploadImage(
    file: UploadedFileInput | undefined,
    folder = 'voyage-de-bloom',
  ): Promise<UploadedImageResult> {
    const validFile = this.validateImageFile(file);

    if (!this.configured) {
      throw new ServiceUnavailableException(
        'Cloudinary media storage is not configured',
      );
    }

    return new Promise<UploadedImageResult>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder,
          resource_type: 'image',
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

  async deleteImage(publicId: string): Promise<{ deleted: boolean }> {
    if (!publicId || publicId.trim().length === 0) {
      throw new BadRequestException('publicId is required');
    }
    if (!this.configured) {
      throw new ServiceUnavailableException(
        'Cloudinary media storage is not configured',
      );
    }

    const res = (await cloudinary.uploader.destroy(publicId)) as {
      result?: string;
    };
    return { deleted: res.result === 'ok' };
  }
}
