import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
export class LoginDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;
  @IsIn(['ADMIN', 'CUSTOMER']) portal!: 'ADMIN' | 'CUSTOMER';
}
export class RegisterDto {
  @IsEmail() @MaxLength(254) email!: string;
  @IsString() @MinLength(8) @MaxLength(128) password!: string;
  @IsString() @Matches(/\S/) @MaxLength(120) fullName!: string;
  @Matches(/^0\d{9,10}$/) phone!: string;
}
export class RefreshDto {
  @IsString() @MinLength(1) refreshToken!: string;
}
export class ProfileDto {
  @IsString() @Matches(/\S/) @MaxLength(120) fullName!: string;
  @Matches(/^0\d{9,10}$/) phone!: string;
  @IsOptional() @IsString() @MaxLength(2000) healthNotes?: string | null;
}
export class WalkInDto {
  @IsString() @Matches(/\S/) @MaxLength(120) fullName!: string;
  @Matches(/^0\d{9,10}$/) phone!: string;
}
