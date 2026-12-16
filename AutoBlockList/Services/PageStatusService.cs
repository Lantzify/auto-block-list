using AutoBlockList.Constants;
using AutoBlockList.Dtos;
using AutoBlockList.Helpers;
using Microsoft.Extensions.Options;
using NPoco;
using Umbraco.Cms.Core.Cache;
using Umbraco.Cms.Core.Models;
using Umbraco.Cms.Core.Services;
using AutoBlockList.Services.interfaces;
using Umbraco.Cms.Infrastructure.Scoping;
using Umbraco.Extensions;
using static Umbraco.Cms.Core.Constants;

namespace AutoBlockList.Services
{
	/// <summary>
	/// Reads, checks and caches which pages are converted. One read per rebuild, then sorted and paged in memory.
	/// </summary>
	internal class PageStatusService
	{
		public const int PageSize = 15;

		private readonly IScopeProvider _scopeProvider;
		private readonly IContentTypeService _contentTypeService;
		private readonly IAppPolicyCache _runtimeCache;
		private readonly IOptions<AutoBlockListSettings> _settings;
		private readonly IAutoBlockListMacroService _macroService;

		public PageStatusService(IScopeProvider scopeProvider, IContentTypeService contentTypeService, AppCaches appCaches, IOptions<AutoBlockListSettings> settings, IAutoBlockListMacroService macroService)
		{
			_macroService = macroService;
			_scopeProvider = scopeProvider;
			_contentTypeService = contentTypeService;
			_runtimeCache = appCaches.RuntimeCache;
			_settings = settings;
		}

		/// <summary>A page of Nested Content pages, counted from 1: not converted first, then by id.</summary>
		public Umbraco.Cms.Core.Models.PagedResult<PageStatus> GetNestedContentPage(int page)
			=> ToPage(GetNestedContentStatus(), page);

		public ConvertCounts GetNestedContentCounts()
			=> ToCounts(GetNestedContentStatus());

		/// <summary>A page of macro pages, counted from 1: not converted first, then by id.</summary>
		public Umbraco.Cms.Core.Models.PagedResult<PageStatus> GetMacroPage(int page)
			=> ToPage(GetMacroStatus(), page);

		public ConvertCounts GetMacroCounts()
			=> ToCounts(GetMacroStatus());

		/// <summary>Every page that holds or held a macro, sorted not converted first, then by id. Shared, so don't change it.</summary>
		public IReadOnlyList<PageStatus> GetMacroStatus()
			=> _runtimeCache.GetCacheItem<IReadOnlyList<PageStatus>>(AutoBlockListConstants.MacroStatusCacheKey, BuildMacroStatus) ?? Array.Empty<PageStatus>();

		/// <summary>Builds the macro list from the database now. Doesn't read or fill the cache, so a run never works from a stale list.</summary>
		public IReadOnlyList<PageStatus> ReadMacroStatusFresh()
			=> BuildMacroStatus();

		/// <summary>Builds the Nested Content list from the database now. Doesn't read or fill the cache, so a run never works from a stale list.</summary>
		public IReadOnlyList<PageStatus> ReadNestedContentStatusFresh()
			=> BuildNestedContentStatus();

		private static Umbraco.Cms.Core.Models.PagedResult<PageStatus> ToPage(IReadOnlyList<PageStatus> all, int page)
		{
			var pageNumber = Math.Max(page, 1);

			return new Umbraco.Cms.Core.Models.PagedResult<PageStatus>(all.Count, pageNumber, PageSize)
			{
				Items = all.Skip((pageNumber - 1) * PageSize).Take(PageSize).ToList()
			};
		}

		private static ConvertCounts ToCounts(IReadOnlyList<PageStatus> all)
			=> new ConvertCounts { NeedConverting = all.Count(x => !x.Converted), Total = all.Count };

		/// <summary>Every Nested Content page, sorted not converted first, then by id. Shared, so don't change it.</summary>
		public IReadOnlyList<PageStatus> GetNestedContentStatus()
			=> _runtimeCache.GetCacheItem<IReadOnlyList<PageStatus>>(AutoBlockListConstants.NCStatusCacheKey, BuildNestedContentStatus) ?? Array.Empty<PageStatus>();

		private IReadOnlyList<PageStatus> BuildNestedContentStatus()
		{
			var aliasFormatting = _settings.Value.AliasFormatting;
			var contentTypes = _contentTypeService.GetAll().ToList();

			// Document types with Nested Content, own or composed: Nested Content property type -> its Block List property type (if any).
			var documentTypes = new Dictionary<Guid, List<(IPropertyType Nc, IPropertyType? Bl)>>();
			foreach (var contentType in contentTypes.Where(x => !x.IsElement))
			{
				var propertyTypes = contentType.CompositionPropertyTypes.ToList();
				var pairs = propertyTypes
					.Where(x => x.PropertyEditorAlias == PropertyEditors.Aliases.NestedContent)
					.Select(nc => (nc, propertyTypes.FirstOrDefault(x => x.PropertyEditorAlias == PropertyEditors.Aliases.BlockList
						&& string.Equals(x.Alias, string.Format(aliasFormatting, nc.Alias), StringComparison.OrdinalIgnoreCase))))
					.ToList();

				if (pairs.Count > 0)
					documentTypes[contentType.Key] = pairs;
			}

			if (documentTypes.Count == 0)
				return Array.Empty<PageStatus>();

			var contentTypeIds = contentTypes.Where(x => documentTypes.ContainsKey(x.Key)).Select(x => x.Id).ToList();
			var propertyTypeIds = documentTypes.Values.SelectMany(x => x).SelectMany(x => new[] { x.Nc.Id, x.Bl?.Id ?? 0 })
				.Where(x => x != 0).Distinct().ToList();

			// Block List stores element types by key, the comparison needs the alias. Built once per rebuild.
			var aliasByKey = contentTypes.ToDictionary(x => x.Key, x => x.Alias);

			var statuses = new List<PageStatus>();
			using (var scope = _scopeProvider.CreateScope(autoComplete: true))
			{
				var rows = scope.Database.Query<NestedContentStatusRow>(AutoBlockListConstants.SQL_NC_STATUS, new { propertyTypeIds, contentTypeIds, documentObjectType = Umbraco.Cms.Core.Constants.ObjectTypes.Document });
				foreach (var pageRows in ByPage(rows, x => x.PageId))
				{
					var first = pageRows[0];
					var pairs = documentTypes[first.ContentTypeKey];

					statuses.Add(new PageStatus
					{
						Id = first.PageId,
						Name = first.Name,
						ContentTypeKey = first.ContentTypeKey,
						Published = first.Published,
						Converted = pairs.All(pair => pair.Bl != null && IsPropertyConverted(pageRows, pair.Nc, pair.Bl, aliasFormatting, aliasByKey))
					});
				}
			}

			return statuses.OrderBy(x => x.Converted).ThenBy(x => x.Id).ToList();
		}

		private IReadOnlyList<PageStatus> BuildMacroStatus()
		{
			// Per document type: the same composed property can vary by culture on one and not on another.
			var propertyTypes = _contentTypeService.GetAll()
				.Where(x => !x.IsElement)
				.ToDictionary(x => x.Key, x => x.CompositionPropertyTypes
					.Where(p => AutoBlockListConstants.RichTextEditor_Block_Alias.Contains(p.PropertyEditorAlias))
					.ToDictionary(p => p.Id));
			var propertyTypeIds = propertyTypes.Values.SelectMany(x => x.Keys).Distinct().ToList();

			if (propertyTypeIds.Count == 0)
				return Array.Empty<PageStatus>();

			var parameters = new object[] { propertyTypeIds, Umbraco.Cms.Core.Constants.ObjectTypes.Document }.Concat(AutoBlockListConstants.MacroLikePatterns).ToArray();

			var statuses = new List<PageStatus>();
			using (var scope = _scopeProvider.CreateScope(autoComplete: true))
			{
				var rows = scope.Database.Query<MacroStatusRow>(AutoBlockListConstants.SQL_MACRO_STATUS, parameters)
					.Where(x => propertyTypes.TryGetValue(x.ContentTypeKey, out var onPage) && onPage.TryGetValue(x.PropertyTypeId, out var propertyType) && IsInUse(propertyType, x.LanguageId, x.Segment));
				foreach (var pageRows in ByPage(rows, x => x.PageId))
				{
					var first = pageRows[0];
					statuses.Add(new PageStatus
					{
						Id = first.PageId,
						Name = first.Name,
						ContentTypeKey = first.ContentTypeKey,
						Published = first.Published,
						// A page is converted when none of its matching values still holds a macro.
						Converted = !pageRows.Any(x => _macroService.HasMacro(x.Value ?? string.Empty))
					});
				}
			}

			return statuses.OrderBy(x => x.Converted).ThenBy(x => x.Id).ToList();
		}

		// Relies on the status SQL's ORDER BY n.id: a page's rows come together, so only one page's rows are held at a time.
		private static IEnumerable<List<T>> ByPage<T>(IEnumerable<T> rows, Func<T, int> pageId)
		{
			var page = new List<T>();
			foreach (var row in rows)
			{
				if (page.Count > 0 && pageId(page[0]) != pageId(row))
				{
					yield return page;
					page = new List<T>();
				}

				page.Add(row);
			}

			if (page.Count > 0)
				yield return page;
		}

		// Pairs the two properties' values by language and segment: each pair has to match.
		private static bool IsPropertyConverted(IEnumerable<NestedContentStatusRow> pageRows, IPropertyType nc, IPropertyType bl, string aliasFormatting, IReadOnlyDictionary<Guid, string> aliasByKey)
		{
			var values = new Dictionary<(int Language, string Segment), (string? Nc, string? Bl)>();

			foreach (var row in pageRows.Where(x => (x.PropertyTypeId == nc.Id && IsInUse(nc, x.LanguageId, x.Segment)) || (x.PropertyTypeId == bl.Id && IsInUse(bl, x.LanguageId, x.Segment))))
			{
				var key = (row.LanguageId ?? 0, row.Segment ?? string.Empty);
				values.TryGetValue(key, out var pair);
				values[key] = row.PropertyTypeId == nc.Id ? (row.Value, pair.Bl) : (pair.Nc, row.Value);
			}

			return values.Values.All(x => NestedContentStatus.IsConverted(x.Nc, x.Bl, aliasFormatting, aliasByKey));
		}

		// Umbraco keeps a property's values per language when it stops varying by culture. Nothing shows or converts them, so they don't count.
		private static bool IsInUse(IPropertyType propertyType, int? languageId, string? segment)
			=> propertyType.VariesByCulture() == languageId.HasValue && (propertyType.VariesBySegment() || string.IsNullOrEmpty(segment));

		private class MacroStatusRow
		{
			public int PageId { get; set; }
			public string? Name { get; set; }
			public Guid ContentTypeKey { get; set; }
			public bool Published { get; set; }
			public int PropertyTypeId { get; set; }
			public int? LanguageId { get; set; }
			public string? Segment { get; set; }
			public string? Value { get; set; }
		}

		private class NestedContentStatusRow
		{
			public int PageId { get; set; }
			public string? Name { get; set; }
			public Guid ContentTypeKey { get; set; }
			public bool Published { get; set; }
			public int? PropertyTypeId { get; set; }
			public int? LanguageId { get; set; }
			public string? Segment { get; set; }
			public string? Value { get; set; }
		}
	}
}
