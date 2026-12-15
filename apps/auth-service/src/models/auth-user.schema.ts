import mongoose, { Connection, Model, Schema } from 'mongoose';

export interface AuthUserDoc {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  password: string;
  role: 'admin' | 'manager' | 'customer';
  image?: string;
  resetOtpHash?: string;
  resetOtpExpiresAt?: Date;
  resetOtpAttempts?: number;
  resetOtpRequestedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AuthUserSchema = new Schema<AuthUserDoc>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },
    role: {
      type: String,
      enum: ['admin', 'manager', 'customer'],
      default: 'customer',
    },
    image: { type: String },
    resetOtpHash: { type: String, select: false },
    resetOtpExpiresAt: { type: Date, select: false },
    resetOtpAttempts: { type: Number, default: 0, select: false },
    resetOtpRequestedAt: { type: Date, select: false },
  },
  { timestamps: true, collection: 'auth_users' }
);

AuthUserSchema.index({ role: 1, createdAt: -1 });

export function getAuthUserModel(conn: Connection): Model<AuthUserDoc> {
  return (
    (conn.models.AuthUser as Model<AuthUserDoc> | undefined) ??
    conn.model<AuthUserDoc>('AuthUser', AuthUserSchema)
  );
}
