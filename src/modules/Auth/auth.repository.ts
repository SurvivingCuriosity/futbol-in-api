import { UserDoc, UserModel } from "@/modules/User/user.model";
import { UserStatus } from "futbol-in-core/enum";
import { Types } from "mongoose";

const findByEmail = (email: string) =>
  UserModel.findOne({ email }).lean<UserDoc | null>();

const findByUsername = (username: string) =>
  UserModel.findOne({ name: username }).lean<UserDoc | null>(); // ajusta si usas campo separado "username"

const findByEmailWithSensitive = (email: string) =>
  UserModel.findOne({ email }).exec(); // no .lean para poder modificar y guardar si quisieras

const findByIdWithSensitive = (id: string) =>
  UserModel.findById(new Types.ObjectId(id)).exec();

const setVerificationCode = async (
  userId: Types.ObjectId,
  codeHash: string,
  expires: Date
) => {
  await UserModel.updateOne(
    { _id: userId },
    {
      $set: {
        verificationCode: codeHash,
        verificationCodeExpires: expires,
        status: "MUST_CONFIRM_EMAIL",
      },
    }
  );
};

const markEmailVerified = async (userId: Types.ObjectId) => {
  await UserModel.updateOne(
    { _id: userId },
    {
      $set: {
        status: UserStatus.DONE,
      },
      $unset: {
        verificationCode: "",
        verificationCodeExpires: "",
      },
    }
  );
};

const setResetCode = async (
  userId: Types.ObjectId,
  codeHash: string,
  expires: Date
) => {
  await UserModel.updateOne(
    { _id: userId },
    { $set: { resetCode: codeHash, resetCodeExpires: expires, resetCodeAttempts: 0 } }
  );
};

const RESET_FIELDS = { resetCode: "", resetCodeExpires: "", resetCodeAttempts: "" };

const clearResetCode = async (userId: Types.ObjectId) => {
  await UserModel.updateOne({ _id: userId }, { $unset: RESET_FIELDS });
};

/** Suma un intento fallido y devuelve cuántos lleva */
const addResetAttempt = async (userId: Types.ObjectId) => {
  const user = await UserModel.findOneAndUpdate(
    { _id: userId },
    { $inc: { resetCodeAttempts: 1 } },
    { new: true }
  ).lean<UserDoc | null>();
  return user?.resetCodeAttempts ?? 0;
};

/**
 * Guarda la contraseña nueva y gasta el código. Quien llega aquí ha demostrado
 * que el correo es suyo, así que también queda verificado.
 */
const resetPassword = async (
  userId: Types.ObjectId,
  passwordHash: string,
  passwordChangedAt: Date
) => {
  await UserModel.updateOne(
    { _id: userId },
    { $set: { password: passwordHash, passwordChangedAt }, $unset: RESET_FIELDS }
  );
  await UserModel.updateOne(
    { _id: userId, status: UserStatus.MUST_CONFIRM_EMAIL },
    {
      $set: { status: UserStatus.DONE },
      $unset: { verificationCode: "", verificationCodeExpires: "" },
    }
  );
};

const setUsernameAndDone = async (userId: Types.ObjectId, username: string) => {
  await UserModel.updateOne(
    { _id: userId },
    { $set: { name: username, status: UserStatus.DONE } }
  );
};

const create = (data: Partial<UserDoc>) => UserModel.create(data);

export const AuthRepository = {
  findByEmail,
  findByUsername,
  findByEmailWithSensitive,
  setVerificationCode,
  markEmailVerified,
  findByIdWithSensitive,
  create,
  setUsernameAndDone,
  setResetCode,
  clearResetCode,
  addResetAttempt,
  resetPassword,
};
