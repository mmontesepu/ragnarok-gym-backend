import { IsOptional, IsString, IsNumber, IsEmail } from 'class-validator';
import { StudentTurn } from '../student.entity';

export class UpdateStudentAdminDto {
  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsString()
  firstName?: string;

  @IsOptional()
  @IsString()
  lastName?: string;

  // NUEVO: RUT DEL ALUMNO
  @IsOptional()
  @IsString()
  rut?: string;

  @IsOptional()
  @IsNumber()
  planId?: number;

  @IsOptional()
  @IsNumber()
  teacherId?: number;

  @IsOptional()
  @IsString()
  fixedHour?: string;

  @IsOptional()
  active?: boolean;
}
