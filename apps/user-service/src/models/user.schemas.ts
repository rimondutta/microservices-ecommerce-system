import { Connection, Model, Schema, Types } from 'mongoose';
import type { UserRole } from '@toyhourse/contracts';

export interface UserAddressDoc {
  _id: Types.ObjectId;
  label: string;
  fullName: string;
  streetAddress: string;
  city: string;
  state: string;
  zipCode: string;
  phoneNumber: string;
  isDefault: boolean;
}

export interface UserProfileDoc {
  _id: Types.ObjectId;
  name: string;
  email: string;
  role: UserRole;
  image?: string | null;
  pushToken?: string;
  expoPushTokens: string[];
  addresses: UserAddressDoc[];
  wishlistProductIds: string[];
  ordersCount: number;
  totalSpent: number;
  lastOrderDate?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const AddressSchema = new Schema<UserAddressDoc>({
  label: { type: String, default: 'Home' },
  fullName: { type: String, required: true },
  streetAddress: { type: String, required: true },
  city: { type: String, required: true },
  state: { type: String, default: '' },
  zipCode: { type: String, default: '' },
  phoneNumber: { type: String, default: '' },
  isDefault: { type: Boolean, default: false },
});

const UserProfileSchema = new Schema<UserProfileDoc>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    role: {
      type: String,
      enum: ['admin', 'manager', 'customer'],
      default: 'customer',
    },
    image: { type: String, default: null },
    pushToken: { type: String },
    expoPushTokens: { type: [String], default: [] },
    addresses: { type: [AddressSchema], default: [] },
    wishlistProductIds: { type: [String], default: [] },
    ordersCount: { type: Number, default: 0, min: 0 },
    totalSpent: { type: Number, default: 0, min: 0 },
    lastOrderDate: { type: Date, default: null },
  },
  { timestamps: true, collection: 'user_profiles' }
);

UserProfileSchema.index({ role: 1, createdAt: -1 });

export function getUserProfileModel(
  conn: Connection
): Model<UserProfileDoc> {
  return (
    (conn.models.UserProfile as Model<UserProfileDoc> | undefined) ??
    conn.model<UserProfileDoc>('UserProfile', UserProfileSchema)
  );
}
