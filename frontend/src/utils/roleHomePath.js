export const roleHomePath = (role) => {
  if (role === 'college_admin') return '/college-admin/dashboard';
  if (role === 'admin') return '/admin/dashboard';
  if (role === 'alumni') return '/alumni/dashboard';
  if (role === 'student') return '/student/dashboard';
  return '/';
};
