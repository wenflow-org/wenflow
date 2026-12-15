/**
 * 创建管理员账号脚本
 * 用法：cd backend && node scripts/create-admin.js
 * 
 * 从环境变量读取配置（backend/.env）；生产环境必须显式提供 INIT_ADMIN_PASSWORD。
 */

require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
// 与后端运行时保持同一依赖：项目使用 bcryptjs（backend/package.json），不是原生 bcrypt。
const bcrypt = require('bcryptjs');

const prisma = new PrismaClient();

// 与 src/services/auth/init-admin.service.ts 保持一致：仅明确的本地开发/测试环境可在未配置时回退默认口令。
const DEFAULT_INIT_ADMIN_PASSWORD = 'ChangeMe_2026_Admin';

// 禁止的示例 / 默认口令（与 src/services/auth/init-admin.service.ts 保持一致）
const DISALLOWED_INIT_ADMIN_PASSWORDS = new Set([
  'admin123',
  'password',
  'yourstrongpassword123',
  'admin@2026strong',
  'changeme_2026_admin',
  'change_me_before_deploy',
]);

async function createAdmin() {
  // 从环境变量读取配置；未配置时仅明确的本地开发/测试环境回退内置默认密码（与 init-admin.service 同口径）。
  // NODE_ENV 漏配 / staging / prod 等非白名单值一律不回退默认口令，避免公开常量成为线上管理员密码。
  const email = process.env.INIT_ADMIN_EMAIL || 'admin@wenflow.local';
  const configured = (process.env.INIT_ADMIN_PASSWORD || '').trim();
  const nodeEnv = String(process.env.NODE_ENV || '').trim().toLowerCase();
  const isLocalDev = nodeEnv === 'development' || nodeEnv === 'test';
  const password = configured || (isLocalDev ? DEFAULT_INIT_ADMIN_PASSWORD : '');
  const name = process.env.INIT_ADMIN_NAME || 'admin';

  try {
    // 仅明确本地开发/测试环境的「未配置」才允许内置默认口令；其余情况必须通过强度校验
    const usesBuiltInDevDefault = !configured && isLocalDev && password === DEFAULT_INIT_ADMIN_PASSWORD;
    if (!usesBuiltInDevDefault && (
      password.length < 12 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)
      || DISALLOWED_INIT_ADMIN_PASSWORDS.has(password.toLowerCase())
    )) {
      throw new Error('INIT_ADMIN_PASSWORD 必须显式设置（生产环境不允许默认口令），且至少 12 位并包含大小写字母和数字，不能使用文档示例 / 默认弱密码');
    }

    // 检查是否已存在管理员
    const existingAdmin = await prisma.users.findFirst({
      where: { 
        OR: [
          { email },
          { name }
        ]
      }
    });

    if (existingAdmin) {
      console.log('✅ 管理员账号已存在');
      console.log('   用户名:', existingAdmin.name);
      console.log('   邮箱:', existingAdmin.email);
      console.log('   无需重复创建');
      return;
    }

    // 加密密码
    const hashedPassword = await bcrypt.hash(password, 10);

    // 创建管理员账号
    const admin = await prisma.users.create({
      data: {
        email,
        password: hashedPassword,
        name,
        isAdmin: true,
        role: 'admin',
        xp: 0,
        currentLevel: 'beginner',
      }
    });

    console.log('✅ 管理员账号创建成功！');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('👤 用户名：', name);
    console.log('📧 邮箱：', email);
    console.log('🔑 密码：已通过环境变量设置，不在终端显示');
    console.log('🆔 ID:', admin.id);
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('\n访问范围由 ADMIN_ACCESS_MODE 或 Admin“连接与安全”页面控制');
    console.log('\n访问管理平台：http://localhost:5173/admin/login');
    
  } catch (error) {
    console.error('❌ 创建管理员失败:', error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

createAdmin();
