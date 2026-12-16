import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';

import { isEmail } from 'class-validator';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Repository,
  DataSource,
  QueryFailedError,
  EntityManager,
  Not,
} from 'typeorm';
import { Student } from './student.entity';
import { UsersService } from '../users/users.service';
import { UserRole } from '../users/user-role.enum';
import { PlansService } from '../plans/plans.service';
import { TeachersService } from '../teachers/teachers.service';
import { StudentTurn } from './student.entity';
import { CreateStudentAdminDto } from './dto/create-student-admin.dto';
import { User } from '../users/user.entity';
import { Teacher } from '../teachers/teacher.entity';
import { WeekDay } from './week-day.enum';
import { FreeSchedule } from '../free-schedules/free-schedule.entity';
import { UpdateStudentAdminDto } from './dto/update-student-admin.dto';
import {
  Plan,
  PlanFrequencyType,
  CommercialPlanType,
} from '../plans/plan.entity';
import {
  StudentSubscription,
  SubscriptionStatus,
} from '../subscriptions/student-subscription.entity';
import {
  getTodayChile,
  validateHour,
  validateDate,
} from '../common/utils/date.util';
import { ScheduleSlot } from '../schedule-slots/schedule-slot.entity';
import { hashPassword } from '../auth/password.util';

@Injectable()
export class StudentsService {
  constructor(
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    private readonly usersService: UsersService,
    private readonly plansService: PlansService,
    private readonly teachersService: TeachersService,
    private readonly dataSource: DataSource,

    @InjectRepository(FreeSchedule)
    private readonly freeScheduleRepo: Repository<FreeSchedule>,
  ) {}

  private usesSubscription(plan: Plan): boolean {
    return (
      plan.frequencyType === PlanFrequencyType.MONTHLY ||
      plan.commercialType === CommercialPlanType.GYM_RAT
    );
  }

  private validateNewPlan(plan: Plan): void {
    if (!plan.active) throw new BadRequestException('Plan inactivo');
    if (
      this.usesSubscription(plan) &&
      process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true'
    ) {
      throw new BadRequestException('Planes comerciales aún no habilitados');
    }
  }

  private async lockStudent(
    manager: EntityManager,
    id: number,
  ): Promise<Student> {
    const locked = await manager
      .getRepository(Student)
      .createQueryBuilder('student')
      .where('student.id = :id', { id })
      .setLock('pessimistic_write')
      .getOne();
    if (!locked) throw new NotFoundException('Alumno no encontrado');
    const student = await manager.findOne(Student, {
      where: { id },
      relations: ['user', 'plan', 'teacher'],
    });
    if (!student) throw new NotFoundException('Alumno no encontrado');
    return student;
  }

  private async validateFixedSlot(
    manager: EntityManager,
    teacher: Teacher,
    hour: string,
  ): Promise<void> {
    validateHour(hour);
    if (!teacher.active) throw new BadRequestException('Profesor inactivo');
    const slot = await manager.findOne(ScheduleSlot, {
      where: { teacher: { id: teacher.id }, hour, active: true },
    });
    if (!slot)
      throw new BadRequestException('Horario no disponible para el profesor');
  }

  private async clearFutureBookings(
    manager: EntityManager,
    studentId: number,
  ): Promise<void> {
    for (const table of ['bookings', 'free_schedules']) {
      await manager
        .createQueryBuilder()
        .delete()
        .from(table)
        .where('"studentId" = :studentId', { studentId })
        .andWhere('"date" > :today', { today: getTodayChile() })
        .andWhere('"status" = :status', { status: 'BOOKED' })
        .execute();
    }
  }

  // ======================================================
  // NUEVO — NORMALIZAR Y VALIDAR RUT CHILENO
  // ======================================================

  private normalizeRut(rut?: string | null): string | null {
    if (rut === undefined || rut === null) {
      return null;
    }

    if (typeof rut !== 'string') {
      throw new BadRequestException('El RUT debe ser un texto');
    }

    if (rut.trim() === '') {
      return null;
    }

    const cleanRut = rut
      .trim()
      .replace(/\./g, '')
      .replace(/-/g, '')
      .replace(/\s/g, '')
      .toUpperCase();

    // Validar estructura del RUT
    if (!/^\d{1,8}[0-9K]$/.test(cleanRut)) {
      throw new BadRequestException('Formato de RUT inválido');
    }

    const body = cleanRut.slice(0, -1).replace(/^0+/, '');

    const dv = cleanRut.slice(-1);

    if (!body) {
      throw new BadRequestException('RUT inválido');
    }

    // Validación mediante módulo 11
    let sum = 0;
    let multiplier = 2;

    for (let i = body.length - 1; i >= 0; i--) {
      sum += Number(body[i]) * multiplier;

      multiplier++;

      if (multiplier > 7) {
        multiplier = 2;
      }
    }

    const result = 11 - (sum % 11);

    const expectedDv =
      result === 11 ? '0' : result === 10 ? 'K' : String(result);

    if (dv !== expectedDv) {
      throw new BadRequestException(
        'El dígito verificador del RUT no es válido',
      );
    }

    // Formato definitivo almacenado en PostgreSQL
    return `${body}-${dv}`;
  }

  // ======================================================
  // NUEVO — CONTROL DE DUPLICIDAD DE RUT
  // ======================================================

  private handleStudentSaveError(error: unknown): never {
    if (error instanceof QueryFailedError) {
      const dbError = error.driverError as {
        code?: string;
        detail?: string;
      };

      if (dbError.code === '23505' && dbError.detail?.includes('(email)')) {
        throw new ConflictException('El correo ya está registrado');
      }
      if (dbError.code === '23505' && dbError.detail?.includes('(rut)')) {
        throw new ConflictException(
          'Ya existe un alumno registrado con ese RUT',
        );
      }
    }

    throw error;
  }

  // ======================================================
  // CREACIÓN NORMAL (NO ADMIN) — SIN CAMBIOS
  // ======================================================

  async create(
    userId: number,
    planId: number,
    teacherId: number,
    turn: StudentTurn,
    fixedHour: string,
  ) {
    const user = await this.usersService.findOneById(userId);

    if (!user || user.role !== UserRole.STUDENT) {
      throw new BadRequestException('User is not a STUDENT');
    }

    const plan = await this.plansService.findOne(planId);

    if (!plan) {
      throw new BadRequestException('Plan not found');
    }

    this.validateNewPlan(plan);
    if (this.usesSubscription(plan)) {
      throw new BadRequestException(
        'Utiliza la creación administrativa para planes comerciales',
      );
    }

    const teacher = await this.teachersService.findOne(teacherId);

    if (!teacher) {
      throw new BadRequestException('Teacher not found');
    }

    const student = this.studentRepo.create({
      user,
      plan,
      teacher,
      turn,
      fixedHour,
      active: true,
    });

    return this.studentRepo.save(student);
  }

  // ======================================================
  // CREACIÓN DESDE ADMIN — TRANSACCIONAL + RUT
  // ======================================================

  async createFromAdmin(dto: CreateStudentAdminDto) {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // 1. Validar email único
      const existingUser = await queryRunner.manager.findOne(User, {
        where: { email: dto.email },
      });

      if (existingUser) {
        throw new BadRequestException('Ya existe un usuario con ese email');
      }

      // ======================================================
      // NUEVO — VALIDAR Y NORMALIZAR RUT
      // ======================================================

      const rut = this.normalizeRut(dto.rut);

      if (rut) {
        const existingStudent = await queryRunner.manager.findOne(Student, {
          where: { rut },
        });

        if (existingStudent) {
          throw new ConflictException(
            'Ya existe un alumno registrado con ese RUT',
          );
        }
      }

      // 2. Obtener plan
      const plan = await this.plansService.findOne(dto.planId);

      if (!plan) {
        throw new BadRequestException('Plan not found');
      }

      this.validateNewPlan(plan);

      let teacher: Teacher | null = null;
      let fixedHour: string | null = null;

      // ==============================
      // PERSONALIZED
      // ==============================

      if (plan.type === 'PERSONALIZED') {
        if (!dto.teacherId || !dto.fixedHour) {
          throw new BadRequestException(
            'Personalizado requiere profesor y horario',
          );
        }

        teacher = await this.teachersService.findOne(dto.teacherId);

        if (!teacher) {
          throw new BadRequestException('Teacher not found');
        }

        const count = await queryRunner.manager.count(Student, {
          where: {
            teacher: { id: dto.teacherId },
            fixedHour: dto.fixedHour,
            active: true,
          },
        });

        if (!this.usesSubscription(plan) && count >= 5) {
          throw new BadRequestException('Horario lleno');
        }

        if (this.usesSubscription(plan)) {
          await this.validateFixedSlot(
            queryRunner.manager,
            teacher,
            dto.fixedHour,
          );
        }
        fixedHour = dto.fixedHour;
      }

      // ==============================
      // CLASS
      // ==============================

      if (plan.type === 'CLASS') {
        if (!dto.teacherId) {
          throw new BadRequestException('Clases requieren profesor');
        }

        teacher = await this.teachersService.findOne(dto.teacherId);

        if (!teacher) {
          throw new BadRequestException('Teacher not found');
        }

        // No se asigna horario fijo
        fixedHour = null;
      }

      // ==============================
      // FREE
      // ==============================

      if (plan.type === 'FREE') {
        teacher = null;
        fixedHour = null;
      }

      // 3. Crear usuario
      const passwordHash = await hashPassword(dto.password);

      const user = queryRunner.manager.create(User, {
        email: dto.email,
        password: passwordHash,
        role: UserRole.STUDENT,
        active: true,
      });

      await queryRunner.manager.save(user);

      // 4. Crear alumno
      const student = queryRunner.manager.create(Student, {
        user,
        plan,
        teacher,
        turn: dto.turn,
        fixedHour,
        weekDays: null,
        active: true,
        firstName: dto.firstName,
        lastName: dto.lastName,

        // NUEVO — RUT DEL ALUMNO
        rut,
      } as any);

      await queryRunner.manager.save(student);

      await queryRunner.commitTransaction();

      const { password: _password, ...safeUser } = user;

      return {
        ...student,
        user: safeUser,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();

      this.handleStudentSaveError(error);
    } finally {
      await queryRunner.release();
    }
  }

  // ======================================================
  // LISTADO DE ALUMNOS + BÚSQUEDA POR RUT
  // ======================================================

  async findAll(search?: string) {
    const qb = this.studentRepo
      .createQueryBuilder('student')
      .leftJoinAndSelect('student.user', 'user')
      .leftJoinAndSelect('student.plan', 'plan')
      .leftJoinAndSelect('student.teacher', 'teacher');

    if (search && search.trim()) {
      const searchValue = search.trim();

      const searchRut = searchValue
        .replace(/\./g, '')
        .replace(/-/g, '')
        .replace(/\s/g, '')
        .toUpperCase();

      if (/^\d+[0-9K]?$/.test(searchRut)) {
        qb.andWhere(
          `(
            LOWER(student.firstName) ILIKE :search
            OR LOWER(student.lastName) ILIKE :search
            OR REPLACE(student.rut, '-', '') ILIKE :searchRut
          )`,
          {
            search: `%${searchValue.toLowerCase()}%`,
            searchRut: `%${searchRut}%`,
          },
        );
      } else {
        qb.andWhere(
          `(
            LOWER(student.firstName) ILIKE :search
            OR LOWER(student.lastName) ILIKE :search
          )`,
          {
            search: `%${searchValue.toLowerCase()}%`,
          },
        );
      }
    }

    return qb.getMany();
  }

  // ======================================================
  // BUSCAR ALUMNO POR ID
  // ======================================================

  findOne(id: number) {
    return this.studentRepo.findOne({
      where: { id },
      relations: ['user', 'plan', 'teacher'],
    });
  }

  // ======================================================
  // ACTIVAR / DESACTIVAR ALUMNO — SIN CAMBIOS
  // ======================================================

  async toggleActive(studentId: number) {
    const queryRunner = this.dataSource.createQueryRunner();

    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const student = await this.lockStudent(queryRunner.manager, studentId);

      if (this.usesSubscription(student.plan) && process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true') {
        throw new BadRequestException('Mensualidades no habilitadas');
      }
      const willBeActive = !student.active;

      // 1. Actualizar estado del alumno y usuario
      student.active = willBeActive;

      if (student.user) {
        student.user.active = willBeActive;

        await queryRunner.manager.save(student.user);
      }

      // 2. Si se bloquea, limpiar ocupaciones futuras
      if (!willBeActive) {
        await this.clearFutureBookings(queryRunner.manager, student.id);
      }

      // 3. Guardar alumno
      const saved = await queryRunner.manager.save(student);

      await queryRunner.commitTransaction();

      return {
        ok: true,
        studentId: saved.id,
        active: saved.active,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();

      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  // ======================================================
  // OBTENER PERFIL DEL ALUMNO
  // El RUT se devuelve automáticamente desde Student
  // ======================================================

  async findByUserId(userId: number) {
    return this.studentRepo.findOne({
      where: {
        user: { id: userId },
      },
      relations: ['user', 'plan', 'teacher'],
    });
  }

  // ======================================================
  // ACTUALIZAR AGENDA SEMANAL — SIN CAMBIOS
  // ======================================================

  async updateStudentSchedule(
    userId: number,
    weekDays: WeekDay[],
    fixedHour: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const found = await this.findByUserId(userId);
      if (!found) throw new NotFoundException('Student not found');
      const student = await this.lockStudent(manager, found.id);
      if (
        student.user?.id !== userId ||
        !student.active ||
        !student.user.active
      ) {
        throw new BadRequestException('Alumno inactivo o no autorizado');
      }
      if (this.usesSubscription(student.plan)) {
        throw new BadRequestException(
          'Utiliza la agenda de reservas por fecha para tu plan comercial',
        );
      }

      const plan = student.plan;

      // ==============================
      // PERSONALIZED
      // ==============================

      if (plan.type === 'PERSONALIZED') {
        if (weekDays.length !== plan.classesPerWeek) {
          throw new BadRequestException(
            `Debes seleccionar ${plan.classesPerWeek} días`,
          );
        }

        // Solo guarda días, no modifica la hora
        student.weekDays = weekDays;

        return manager.save(Student, student);
      }

      // ==============================
      // FREE
      // ==============================

      if (plan.type === 'FREE') {
        if (!fixedHour) {
          throw new BadRequestException('Debes seleccionar horario');
        }

        if (weekDays.length !== plan.classesPerWeek) {
          throw new BadRequestException(
            `Debes seleccionar ${plan.classesPerWeek} días`,
          );
        }

        // Validar rango horario
        if (
          fixedHour < plan.weekdayStartHour ||
          fixedHour > plan.weekdayEndHour
        ) {
          throw new BadRequestException('Horario fuera de rango del plan');
        }

        student.weekDays = weekDays;
        student.fixedHour = fixedHour;

        return manager.save(Student, student);
      }

      // ==============================
      // CLASS
      // ==============================

      if (plan.type === 'CLASS') {
        throw new BadRequestException(
          'Este plan se agenda por clases, no por perfil',
        );
      }

      throw new BadRequestException('Tipo de plan no válido');
    });
  }

  // ======================================================
  // AGREGAR HORARIO LIBRE — SIN CAMBIOS
  // ======================================================

  async addFreeSchedule(userId: number, date: string, hour: string) {
    return this.dataSource.transaction(async (manager) => {
      const found = await this.findByUserId(userId);
      if (!found) throw new NotFoundException('Student not found');
      const student = await this.lockStudent(manager, found.id);
      if (
        student.user?.id !== userId ||
        !student.active ||
        !student.user.active
      ) {
        throw new BadRequestException('Alumno inactivo o no autorizado');
      }
      if (student.plan.type !== 'FREE')
        throw new BadRequestException('Solo planes FREE pueden usar esto');
      if (this.usesSubscription(student.plan)) {
        throw new BadRequestException(
          'Utiliza el servicio de reservas libres para tu plan comercial',
        );
      }
      validateDate(date);
      validateHour(hour);
      if (date < getTodayChile()) throw new BadRequestException('Fecha pasada');
      const day = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (day === 0) throw new BadRequestException('Domingo no disponible');
      const start =
        day === 6
          ? student.plan.saturdayStartHour
          : student.plan.weekdayStartHour;
      const end =
        day === 6 ? student.plan.saturdayEndHour : student.plan.weekdayEndHour;
      if (!start || !end || hour < start || hour > end)
        throw new BadRequestException('Horario fuera de rango del plan');
      const repo = manager.getRepository(FreeSchedule);
      const existing = await repo
        .createQueryBuilder('schedule')
        .setLock('pessimistic_write')
        .where('schedule.studentId = :id AND schedule.date = :date', {
          id: student.id,
          date,
        })
        .getOne();
      if (
        existing &&
        (existing.status !== 'BOOKED' || existing.subscriptionId != null)
      ) {
        throw new BadRequestException('Reserva protegida');
      }
      if (existing) await repo.update(existing.id, { hour });
      else await repo.insert({ studentId: student.id, date, hour });
      return { ok: true };
    });
  }

  // ======================================================
  // ACTUALIZAR ALUMNO DESDE ADMIN + RUT
  // ======================================================

  async updateFromAdmin(studentId: number, dto: UpdateStudentAdminDto) {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const student = await this.lockStudent(manager, studentId);
        if (dto.email !== undefined) {
          if (typeof dto.email !== 'string' || !isEmail(dto.email.trim())) {
            throw new BadRequestException('Correo electrónico inválido');
          }
          const email = dto.email.trim();
          if (email !== student.user.email) {
            const duplicate = await manager.getRepository(User).createQueryBuilder('u')
              .where('LOWER(u.email) = LOWER(:email)', { email })
              .andWhere('u.id <> :id', { id: student.user.id }).getOne();
            if (duplicate) throw new ConflictException('El correo ya está registrado');
            await manager.update(User, student.user.id, { email });
            student.user.email = email;
          }
        }
        const originalPlan = student.plan;
        if (
          dto.planId !== undefined &&
          (!Number.isInteger(dto.planId) || dto.planId <= 0)
        ) {
          throw new BadRequestException('Plan inválido');
        }
        const changesAssignment =
          (dto.planId !== undefined && dto.planId !== originalPlan.id) ||
          (dto.teacherId != null && dto.teacherId !== student.teacher?.id) ||
          (dto.fixedHour != null && dto.fixedHour !== student.fixedHour);
        if (
          changesAssignment &&
          this.usesSubscription(originalPlan) &&
          process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true'
        ) {
          throw new BadRequestException(
            'Planes comerciales aún no habilitados',
          );
        }
        if (changesAssignment) {
          const pending = await manager
            .getRepository(StudentSubscription)
            .createQueryBuilder('subscription')
            .where('subscription.studentId = :studentId', { studentId })
            .andWhere('subscription.status = :status', {
              status: SubscriptionStatus.ACTIVE,
            })
            .andWhere('subscription.endDate > :today', {
              today: getTodayChile(),
            })
            .getCount();
          if (pending)
            throw new ConflictException(
              'Existe una mensualidad vigente o futura; regulariza antes de cambiar la asignación',
            );
        }

        // Actualizar nombre
        if (dto.firstName !== undefined) {
          student.firstName = dto.firstName;
        }

        // Actualizar apellido
        if (dto.lastName !== undefined) {
          student.lastName = dto.lastName;
        }

        // ======================================================
        // NUEVO — ACTUALIZAR RUT DEL ALUMNO
        // ======================================================

        if (dto.rut !== undefined) {
          const rut = this.normalizeRut(dto.rut);

          if (!rut) {
            throw new BadRequestException('Debes ingresar un RUT válido');
          }

          const existingStudent = await manager.findOne(Student, {
            where: { rut },
          });

          if (existingStudent && existingStudent.id !== student.id) {
            throw new ConflictException(
              'Ya existe otro alumno registrado con ese RUT',
            );
          }

          student.rut = rut;
        }

        // ======================================================
        // ACTUALIZAR PLAN
        // ======================================================

        if (changesAssignment && dto.planId) {
          const plan = await this.plansService.findOne(dto.planId);

          if (!plan) {
            throw new BadRequestException('Plan not found');
          }

          if (plan.id !== originalPlan.id) this.validateNewPlan(plan);
          student.plan = plan;

          if (!plan.requiresTeacher) {
            student.teacher = null;
            student.fixedHour = null;
          }
        }

        // ======================================================
        // ACTUALIZAR PROFESOR Y HORARIO
        // ======================================================

        if (changesAssignment && student.plan.requiresTeacher) {
          if (dto.teacherId) {
            const teacher = await this.teachersService.findOne(dto.teacherId);

            if (!teacher) {
              throw new BadRequestException('Teacher not found');
            }

            student.teacher = teacher;
          }

          if (dto.fixedHour) {
            if (!student.teacher) {
              throw new BadRequestException('Student has no teacher assigned');
            }

            const count = await manager.count(Student, {
              where: {
                teacher: { id: student.teacher.id },
                fixedHour: dto.fixedHour,
                active: true,
                id: Not(student.id),
              },
            });

            if (!this.usesSubscription(student.plan) && count >= 5) {
              throw new BadRequestException('Horario lleno');
            }

            student.fixedHour = dto.fixedHour;
          }
        }

        // ======================================================
        // ACTUALIZAR ESTADO Y GUARDAR
        // ======================================================

        // No cambiar asignaciones comerciales con reservas pendientes.
        if (
          changesAssignment &&
          (this.usesSubscription(originalPlan) ||
            this.usesSubscription(student.plan))
        ) {
          for (const table of ['bookings', 'free_schedules']) {
            const pending = await manager
              .createQueryBuilder()
              .select('1', 'pending')
              .from(table, 'reservation')
              .where('reservation."studentId" = :studentId', { studentId })
              .andWhere('reservation."date" >= :today', {
                today: getTodayChile(),
              })
              .andWhere('reservation."status" = :status', { status: 'BOOKED' })
              .limit(1)
              .getRawOne();
            if (pending) {
              throw new ConflictException(
                'Existen reservas pendientes; regulariza antes de cambiar la asignación',
              );
            }
          }
        }

        if (changesAssignment && this.usesSubscription(student.plan)) {
          if (student.plan.type === 'PERSONALIZED') {
            if (!student.teacher || !student.fixedHour)
              throw new BadRequestException(
                'Personalizado requiere profesor y horario',
              );
            await this.validateFixedSlot(
              manager,
              student.teacher,
              student.fixedHour,
            );
          }
          student.weekDays = [];
        }
        if (dto.active !== undefined) {
          if (dto.active !== student.active && this.usesSubscription(student.plan) && process.env.SUBSCRIPTIONS_WRITE_ENABLED !== 'true') {
            throw new BadRequestException('Mensualidades no habilitadas');
          }
          student.active = dto.active;
          if (!dto.active) await this.clearFutureBookings(manager, student.id);

          if (student.user) {
            student.user.active = dto.active;

            await manager.save(User, student.user);
          }
        }

        const saved = await manager.save(Student, student);
        const { password: _password, ...safeUser } = student.user;
        return { ...saved, user: safeUser };
      });
    } catch (error) {
      this.handleStudentSaveError(error);
    }
  }
}
