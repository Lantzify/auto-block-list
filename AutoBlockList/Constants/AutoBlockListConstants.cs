using static Umbraco.Cms.Core.Constants;

namespace AutoBlockList.Constants
{
    public static class AutoBlockListConstants
    {
        public const string CheckLogs = "Check logs for further details";
        internal const string NCStatusCacheKey = "AutoBlockListNCStatus";
        internal const string MacroStatusCacheKey = "AutoBlockListMacroStatus";

        public static Guid ContentTypeFolderGuid = Guid.Parse("2befed8a-d4a0-43fb-ad34-453cb6c2f63d");

		public static readonly string[] DefaultNC = {
            "name",
            "ncContentTypeAlias",
            "PropType",
            "key"
        };

        public static readonly string[] RichTextEditor_Block_Alias = {

		    PropertyEditors.Aliases.TinyMce,
		    PropertyEditors.Aliases.BlockList,
            PropertyEditors.Aliases.BlockGrid
	    };

		/// <summary>
		/// One row per page and property value, for the current version of every non-trashed page of the given
		/// document types. A page with none of the given properties set still gets one row, with empty property columns.
		/// Content templates are in the same tables, so the query takes only nodes of the document object type.
		/// Plain SQL that SQLite and SQL Server both run; every id is a parameter.
		/// </summary>
		internal const string SQL_NC_STATUS = @"
SELECT
    n.id AS PageId,
    n.text AS Name,
    ctn.uniqueId AS ContentTypeKey,
    d.published AS Published,
    pd.propertyTypeId AS PropertyTypeId,
    pd.languageId AS LanguageId,
    pd.segment AS Segment,
    COALESCE(pd.textValue, pd.varcharValue) AS Value
FROM
    umbracoNode AS n
    INNER JOIN umbracoDocument AS d ON d.nodeId = n.id
    INNER JOIN umbracoContent AS c ON c.nodeId = n.id
    INNER JOIN umbracoNode AS ctn ON ctn.id = c.contentTypeId
    INNER JOIN umbracoContentVersion AS cv ON cv.nodeId = n.id AND cv.[current] = 1
    LEFT JOIN umbracoPropertyData AS pd ON pd.versionId = cv.id AND pd.propertyTypeId IN (@propertyTypeIds)
WHERE
    n.trashed = 0
    AND n.nodeObjectType = @documentObjectType
    AND (d.published = 1 OR d.edited = 1)
    AND c.contentTypeId IN (@contentTypeIds)
ORDER BY
    n.id ASC";

		/// <summary>
		/// LIKE patterns, passed as parameters, that find any value that holds a macro or a converted block.
		/// They are a superset of what IAutoBlockListMacroService.HasMacro matches, so the SQL only narrows the read.
		/// </summary>
		internal static readonly string[] MacroLikePatterns = {
			"%UMBRACO_MACRO%",
			"%umb_macro%",
			"%umb-macro-holder%",
			"%data-macro-alias%",
			"%umb-rte-block%"
		};

		/// <summary>
		/// One row per rich text, Block List or Block Grid value of the current version of every non-trashed page
		/// whose value matches one of <see cref="MacroLikePatterns"/>. Plain SQL that SQLite and SQL Server both run.
		/// Content templates are in the same tables, so the query takes only nodes of the document object type.
		/// Parameters: @0 the property type ids, @1 the document object type, @2.. the patterns in order.
		/// </summary>
		internal static readonly string SQL_MACRO_STATUS = @"
SELECT
    n.id AS PageId,
    n.text AS Name,
    ctn.uniqueId AS ContentTypeKey,
    d.published AS Published,
    pd.propertyTypeId AS PropertyTypeId,
    pd.languageId AS LanguageId,
    pd.segment AS Segment,
    pd.textValue AS Value
FROM
    umbracoNode AS n
    INNER JOIN umbracoDocument AS d ON d.nodeId = n.id
    INNER JOIN umbracoContent AS c ON c.nodeId = n.id
    INNER JOIN umbracoNode AS ctn ON ctn.id = c.contentTypeId
    INNER JOIN umbracoContentVersion AS cv ON cv.nodeId = n.id AND cv.[current] = 1
    INNER JOIN umbracoPropertyData AS pd ON pd.versionId = cv.id
WHERE
    n.trashed = 0
    AND n.nodeObjectType = @1
    AND (d.published = 1 OR d.edited = 1)
    AND pd.propertyTypeId IN (@0)
    AND (
        " + string.Join(" OR ", MacroLikePatterns.Select((_, i) => $"pd.textValue LIKE @{i + 2}")) + @"
    )
ORDER BY
    n.id ASC";

		public enum Status
        {
            Success,
            Skipped,
            Failed
        };

    }
}