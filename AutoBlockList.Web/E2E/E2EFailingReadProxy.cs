using System.Reflection;
using System.Runtime.ExceptionServices;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace AutoBlockList.Web.E2E
{
	/// <summary>
	/// E2E only: wraps a service so a spec can make a Remove all route fail before it has read what to remove.
	/// Every call to the service throws during a request to an AutoBlockListApi RemoveAll route with an X-E2E-Fail-Read header.
	/// </summary>
	public class E2EFailingReadProxy<TService> : DispatchProxy where TService : class
	{
		private TService _inner = null!;
		private IHttpContextAccessor _httpContextAccessor = null!;

		public static void Wrap(IServiceCollection services)
		{
			var original = services.Last(x => x.ServiceType == typeof(TService));
			services.Replace(ServiceDescriptor.Describe(typeof(TService), provider =>
			{
				var proxy = Create<TService, E2EFailingReadProxy<TService>>();
				var failing = (E2EFailingReadProxy<TService>)(object)proxy;
				failing._inner = (TService)(original.ImplementationFactory?.Invoke(provider) ?? ActivatorUtilities.CreateInstance(provider, original.ImplementationType!));
				failing._httpContextAccessor = provider.GetRequiredService<IHttpContextAccessor>();
				return proxy;
			}, original.Lifetime));
		}

		protected override object? Invoke(MethodInfo? method, object?[]? args)
		{
			var request = _httpContextAccessor.HttpContext?.Request;
			if (request?.Path.Value?.Contains("/AutoBlockListApi/RemoveAll", StringComparison.OrdinalIgnoreCase) == true && request.Headers.ContainsKey("X-E2E-Fail-Read"))
				throw new InvalidOperationException("Read failed on purpose by the E2E proxy");

			try
			{
				return method!.Invoke(_inner, args);
			}
			catch (TargetInvocationException ex) when (ex.InnerException != null)
			{
				ExceptionDispatchInfo.Throw(ex.InnerException);
				throw;
			}
		}
	}
}
