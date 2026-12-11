-- Non-admin users are locked to one device; a new device is blocked and admins are alerted.
ALTER TABLE `User`
  ADD COLUMN `boundDeviceId` VARCHAR(64) NULL,
  ADD COLUMN `boundDeviceLabel` VARCHAR(255) NULL,
  ADD COLUMN `boundDeviceAt` DATETIME(3) NULL;

-- The device each sign-in came from, shown on the admin security dashboard.
ALTER TABLE `RefreshToken` ADD COLUMN `deviceId` VARCHAR(64) NULL;
