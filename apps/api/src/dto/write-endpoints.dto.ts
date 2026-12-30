import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

/** BE-1: Runtime-validated DTO classes for core write endpoints. */

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MaxLength(256)
  password!: string;
}

export class AlertDecisionDto {
  @IsString()
  @MaxLength(64)
  decision!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class UpdateSettingDto {
  value!: any;
}

export class RulesEvaluateDto {
  @IsString()
  @MaxLength(64)
  kind!: string;

  @IsObject()
  inputs!: Record<string, unknown>;
}

export class PortalVsSapReconDto {
  @IsArray()
  instruments!: Array<Record<string, unknown>>;
}

export class UpsertFacilityLimitDto {
  @IsString()
  @MaxLength(64)
  bankCode!: string;

  @IsString()
  @MaxLength(64)
  facilityType!: string;

  @IsNumber()
  @Min(0)
  sanctionedInr!: number;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  sanctionRef?: string;

  @IsOptional()
  @IsString()
  validUntil?: string;
}

export class ResolveReconBreakDto {
  @IsString()
  @MaxLength(64)
  status!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

export class SignoffPeriodDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}
