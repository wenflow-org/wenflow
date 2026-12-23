import { z } from 'zod';
import { validateUsername } from './username-policy';

/**
 * PUT /users/me 请求体：name 可缺省（不传=不改），传了就先 trim 再按 username-policy 校验。
 * 规则/文案与注册一致（2–64、Unicode 字母数字/_/-）；错误以 VALIDATION_ERROR 400 返回。
 * 请求体本身可缺省，用 prefault({}) 保持空体可继续（不做任何更新）。
 */
export const userProfileBodySchema = z.object({
  name: z.string({ error: 'name 必须为字符串' })
    .trim()
    .superRefine((value, ctx) => {
      const error = validateUsername(value);
      if (error) ctx.addIssue({ code: 'custom', message: error });
    })
    .optional()
}).passthrough().prefault({});
